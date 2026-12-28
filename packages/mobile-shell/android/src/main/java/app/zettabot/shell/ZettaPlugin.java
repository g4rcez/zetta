package app.zettabot.shell;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

/**
 * The native side of the phone app.
 *
 * Two doors, on purpose:
 * 1. The Capacitor methods below. Capacitor answers its bridge only to the main frame of the app's own bundled page, so these are the
 *    launcher's: the server list, asking a server who it is, the camera, the lock.
 * 2. The {@code zettaBridge} message listener, for a server's own page. It answers only the main frame of an https origin that is on
 *    the person's list, and offers a short fixed set of harmless calls ({@link #handlePage}). A page a bot wrote runs in an iframe and
 *    is never answered.
 *
 * The plugin also decides what the window's main frame may show ({@link ShellClient}): the launcher and the listed servers. Any other
 * site opens in the system browser, so a page we do not know never runs inside the app.
 */
@CapacitorPlugin(name = "Zetta")
public class ZettaPlugin extends Plugin {

    /** The launcher's list, light and dark ({@code --bg} in apps/mobile/src/launcher/index.css). Its dark is also the splash's ground. */
    private static final String DARK_GROUND = "#0f0f11";
    private static final String LIGHT_GROUND = "#fbfbfc";

    private ShellStore store;
    private LockCover lockCover;
    /** Old system web views cannot tell a page's frame and origin to the native side; on those no server page is opened at all. */
    private boolean safeChannel;
    /** The page a tapped notification asked for, kept until the launcher takes it. */
    private volatile String[] openRequest;
    private ShareInbox inbox;
    /** Every read and write of the waiting share runs here, in order, off the main thread: copying a shared file can take a while. */
    private final java.util.concurrent.ExecutorService shareQueue = java.util.concurrent.Executors.newSingleThreadExecutor();
    /** The server the person sent the waiting share to (they pick it in the launcher). Only its page may take the share. */
    private volatile String shareTarget;

    @Override
    public void load() {
        store = new ShellStore(getContext());
        inbox = new ShareInbox(getContext());
        // The app was opened by "Share" from another app: the launcher that is loading shows it (`pendingShare` waits for the copy).
        takeShare(getActivity().getIntent(), false);
        safeChannel = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        WebView webView = bridge.getWebView();
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        bridge.setWebViewClient(new ShellClient());
        if (safeChannel) {
            // Every origin may post, and each message is checked here: main frame, https, and on the person's list right now.
            WebViewCompat.addWebMessageListener(
                webView,
                "zettaBridge",
                Collections.singleton("*"),
                (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
                    String id = "";
                    String answer;
                    try {
                        JSONObject body = new JSONObject(message.getData() == null ? "" : message.getData());
                        id = body.optString("id");
                        if (!isMainFrame || !store.allows(sourceOrigin)) {
                            answer = error(id, "REFUSED");
                        } else {
                            JSONObject args = body.optJSONObject("args");
                            if (args == null) args = new JSONObject();
                            String method = body.optString("method");
                            if (method.startsWith("share")) {
                                // Answered later, from the share queue.
                                handleShare(id, method, args, ShellStore.originOf(sourceOrigin), replyProxy);
                                return;
                            }
                            if (method.equals("scan")) {
                                // Answered when the person has scanned a code or closed the camera.
                                handleScan(id, args.optString("kind"), replyProxy);
                                return;
                            }
                            answer = handlePage(id, method, args);
                        }
                    } catch (Exception e) {
                        answer = error(id, "INVALID");
                    }
                    replyProxy.postMessage(answer);
                }
            );
        }
        // The app starts on the splash, which is dark whatever the phone's setting is.
        chrome(DARK_GROUND, true);
        lockCover = new LockCover(getActivity(), store);
        lockCover.start();
        // The phone's back button: back in the page's history, then from a server to the list of servers, then out of the app.
        getActivity()
            .getOnBackPressedDispatcher()
            .addCallback(
                getActivity(),
                new androidx.activity.OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        WebView view = bridge.getWebView();
                        String url = view.getUrl();
                        if (view.canGoBack()) view.goBack();
                        else if (url != null && !isLauncher(Uri.parse(url))) showLauncher();
                        else getActivity().moveTaskToBack(true);
                    }
                }
            );
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        takeShare(intent, true);
    }

    /** Keeps what another app shared. With the app already open, the launcher comes up to ask where it goes. */
    private void takeShare(Intent intent, boolean running) {
        if (!ShareInbox.isShare(intent)) return;
        // The activity keeps its intent and hands it over again when it is rebuilt (a rotation): one share must not arrive twice.
        boolean replay = (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
        if (replay) return;
        shareTarget = null;
        shareQueue.execute(() -> {
            if (inbox.receive(intent) && running) showLauncher();
        });
    }

    /** The share calls of a server's page. Only the server the person picked is answered with the share, and only until it is done. */
    private void handleShare(String id, String method, JSONObject args, String origin, androidx.webkit.JavaScriptReplyProxy reply) {
        boolean chosen = origin != null && origin.equals(shareTarget);
        shareQueue.execute(() -> {
            String answer;
            try {
                JSONObject result = new JSONObject();
                switch (method) {
                    case "shareTake":
                        JSONObject item = chosen ? inbox.summary() : null;
                        result.put("item", item == null ? JSONObject.NULL : item);
                        answer = new JSONObject().put("id", id).put("result", result).toString();
                        break;
                    case "shareFile":
                        String data = chosen ? inbox.data(args.optString("id"), args.optInt("index", -1)) : null;
                        answer = data == null ? error(id, "GONE") : new JSONObject().put("id", id).put("result", result.put("data", data)).toString();
                        break;
                    case "shareDone":
                        if (chosen) {
                            inbox.discard();
                            shareTarget = null;
                        }
                        answer = chosen ? new JSONObject().put("id", id).put("result", result).toString() : error(id, "REFUSED");
                        break;
                    default:
                        answer = error(id, "UNKNOWN_METHOD");
                }
            } catch (Exception e) {
                answer = error(id, "INVALID");
            }
            String sent = answer;
            bridge.executeOnMainThread(() -> reply.postMessage(sent));
        });
    }

    @Override
    protected void handleOnResume() {
        if (lockCover != null) lockCover.onResume();
    }

    @Override
    protected void handleOnPause() {
        if (lockCover != null) lockCover.onPause();
    }

    // What the window may show.

    private boolean isLauncher(Uri uri) {
        Uri local = Uri.parse(bridge.getLocalUrl());
        return (
            local.getScheme() != null &&
            local.getScheme().equals(uri.getScheme()) &&
            local.getHost() != null &&
            local.getHost().equals(uri.getHost()) &&
            local.getPort() == uri.getPort()
        );
    }

    private boolean mayShow(Uri uri) {
        return isLauncher(uri) || "about:blank".equals(uri.toString()) || (safeChannel && store.allows(uri));
    }

    private void showLauncher() {
        bridge.executeOnMainThread(() -> bridge.getWebView().loadUrl(bridge.getLocalUrl()));
    }

    private final class ShellClient extends BridgeWebViewClient {

        ShellClient() {
            super(bridge);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            // A frame inside a page (a bot's artifact, an embedded viewer) is the page's own business and has no native door.
            if (!request.isForMainFrame()) return false;
            if (mayShow(uri)) return false;
            com.getcapacitor.Logger.warn("Zetta", "navigation refused: " + uri.getScheme() + "://" + uri.getAuthority() + " gesture=" + request.hasGesture() + " redirect=" + request.isRedirect());
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            // Only something the person did leaves the app; a page cannot bounce them to a site by itself.
            boolean leaves = scheme.equals("https") || scheme.equals("http") || scheme.equals("mailto") || scheme.equals("tel");
            if (leaves && request.hasGesture() && !request.isRedirect()) {
                try {
                    getActivity().startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException ignored) {
                    // Nothing on the phone opens it.
                }
            }
            // `javascript:`, `file:`, `data:`, `blob:` and every other scheme open nowhere as a page.
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            // A navigation the rule above is never asked about (a form post, a server redirect on some versions) still ends here.
            if (url != null && !mayShow(Uri.parse(url))) {
                com.getcapacitor.Logger.warn("Zetta", "page start refused: " + Uri.parse(url).getScheme() + "://" + Uri.parse(url).getAuthority());
                view.stopLoading();
                showLauncher();
                return;
            }
            super.onPageStarted(view, url, favicon);
        }
    }

    // A server's page.

    private static String error(String id, String code) {
        try {
            return new JSONObject().put("id", id).put("error", code).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /**
     * The camera for a server's page. The person sees it and closes it when they want; the page gets the text of the one code they point it
     * at, never a picture. What the text says is the page's to judge.
     */
    private void handleScan(String id, String kind, androidx.webkit.JavaScriptReplyProxy reply) {
        if (!kind.equals("qr") && !kind.equals("product")) {
            reply.postMessage(error(id, "INVALID"));
            return;
        }
        readCode(
            kind,
            text -> {
                String answer;
                try {
                    JSONObject result = new JSONObject().put("text", text == null ? JSONObject.NULL : text);
                    answer = new JSONObject().put("id", id).put("result", result).toString();
                } catch (org.json.JSONException e) {
                    answer = error(id, "INVALID");
                }
                reply.postMessage(answer);
            },
            () -> reply.postMessage(error(id, "NO_CAMERA"))
        );
    }

    /** Everything a server's page can ask. Nothing here reads the server list, another server's data or the phone's files; what the person shared to this server is handed over by {@link #handleShare}. */
    private String handlePage(String id, String method, JSONObject args) throws Exception {
        JSONObject result = new JSONObject();
        switch (method) {
            case "info":
                PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
                result.put("kind", "mobile").put("platform", "android").put("version", info.versionName).put("protocol", 1);
                break;
            case "showServers":
                showLauncher();
                break;
            case "haptic":
                haptic(args.optString("style", "light"));
                break;
            case "chrome":
                chrome(args.optString("background"), "dark".equals(args.optString("scheme")));
                break;
            default:
                return error(id, "UNKNOWN_METHOD");
        }
        return new JSONObject().put("id", id).put("result", result).toString();
    }

    /** The page says which colour it paints, so the strips beside it (status bar, navigation bar) match its theme. */
    private void chrome(String background, boolean dark) {
        if (!background.matches("\\#[0-9a-fA-F]{6}")) return;
        int color = android.graphics.Color.parseColor(background);
        bridge.executeOnMainThread(() -> {
            android.view.Window window = getActivity().getWindow();
            window.getDecorView().setBackgroundColor(color);
            android.view.View parent = (android.view.View) bridge.getWebView().getParent();
            if (parent != null) parent.setBackgroundColor(color);
            androidx.core.view.WindowInsetsControllerCompat bars = androidx.core.view.WindowCompat.getInsetsController(window, window.getDecorView());
            bars.setAppearanceLightStatusBars(!dark);
            bars.setAppearanceLightNavigationBars(!dark);
        });
    }

    private void haptic(String style) {
        bridge.executeOnMainThread(() -> {
            int kind;
            switch (style) {
                case "success":
                    kind = Build.VERSION.SDK_INT >= 30 ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.VIRTUAL_KEY;
                    break;
                case "warning":
                case "error":
                    kind = Build.VERSION.SDK_INT >= 30 ? HapticFeedbackConstants.REJECT : HapticFeedbackConstants.LONG_PRESS;
                    break;
                case "selection":
                    kind = HapticFeedbackConstants.CLOCK_TICK;
                    break;
                case "medium":
                    kind = HapticFeedbackConstants.LONG_PRESS;
                    break;
                default:
                    kind = HapticFeedbackConstants.VIRTUAL_KEY;
            }
            bridge.getWebView().performHapticFeedback(kind);
        });
    }

    // The launcher.

    @PluginMethod
    public void loadServers(PluginCall call) {
        JSObject result = new JSObject();
        String json = store.serversJson();
        result.put("json", json == null ? JSONObject.NULL : json);
        call.resolve(result);
    }

    @PluginMethod
    public void saveServers(PluginCall call) {
        try {
            String json = call.getString("json");
            List<String> origins = call.getArray("origins").toList();
            if (json == null || json.length() > 256 * 1024 || origins.size() > 100) throw new IllegalArgumentException();
            store.save(json, origins);
            call.resolve();
        } catch (Exception e) {
            call.reject("INVALID");
        }
    }

    @PluginMethod
    public void getJson(PluginCall call) {
        String url = call.getString("url");
        if (ShellStore.normalize(url) == null) {
            call.reject("INVALID");
            return;
        }
        bridge.execute(() -> {
            try {
                JsonFetch.Answer answer = JsonFetch.get(url);
                JSObject result = new JSObject();
                result.put("status", answer.status);
                result.put("body", answer.body);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("UNREACHABLE");
            }
        });
    }

    @PluginMethod
    public void scan(PluginCall call) {
        readCode(
            "qr",
            text -> {
                JSObject result = new JSObject();
                result.put("text", text == null ? JSONObject.NULL : text);
                call.resolve(result);
            },
            () -> call.reject("NO_CAMERA")
        );
    }

    /** Opens the system's reader for one code: a QR code, or the barcode of a product. The text is null when the person closes it. */
    private void readCode(String kind, java.util.function.Consumer<String> done, Runnable failed) {
        try {
            GmsBarcodeScannerOptions.Builder options = new GmsBarcodeScannerOptions.Builder();
            // One kind at a time: a package often has a QR code beside its barcode.
            if (kind.equals("product")) options.setBarcodeFormats(Barcode.FORMAT_EAN_13, Barcode.FORMAT_EAN_8, Barcode.FORMAT_UPC_A);
            else options.setBarcodeFormats(Barcode.FORMAT_QR_CODE);
            GmsBarcodeScanning.getClient(getActivity(), options.build())
                .startScan()
                .addOnSuccessListener(code -> done.accept(code.getRawValue()))
                .addOnCanceledListener(() -> done.accept(null))
                .addOnFailureListener(e -> failed.run());
        } catch (RuntimeException e) {
            failed.run();
        }
    }

    @PluginMethod
    public void getSettings(PluginCall call) {
        JSObject result = new JSObject();
        result.put("lock", store.lock());
        result.put("biometry", LockCover.biometry(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void setLock(PluginCall call) {
        String wanted = "biometric".equals(call.getString("lock")) ? "biometric" : "off";
        // Changing the lock in either direction asks first: someone holding an unlocked phone cannot switch it off quietly.
        bridge.executeOnMainThread(() ->
            LockCover.authenticate(getActivity(), ok -> {
                if (ok) {
                    store.setLock(wanted);
                    lockCover.lockChanged();
                }
                JSObject result = new JSObject();
                result.put("changed", ok);
                call.resolve(result);
            })
        );
    }

    @PluginMethod
    public void pendingShare(PluginCall call) {
        shareQueue.execute(() -> {
            JSObject result = new JSObject();
            JSONObject item = inbox.summary();
            result.put("item", item == null ? JSONObject.NULL : item);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void discardShare(PluginCall call) {
        shareTarget = null;
        shareQueue.execute(() -> {
            inbox.discard();
            call.resolve();
        });
    }

    @PluginMethod
    public void giveShare(PluginCall call) {
        String origin = ShellStore.normalize(call.getString("origin"));
        if (origin == null || !store.allows(Uri.parse(origin))) {
            call.reject("INVALID");
            return;
        }
        shareTarget = origin;
        call.resolve();
    }

    /** The launcher's splash or list is on the screen, and the strips take its colour. The list follows the phone's own light or dark setting. */
    @PluginMethod
    public void shown(PluginCall call) {
        int night = getContext().getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
        boolean dark = !"list".equals(call.getString("view")) || night == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        chrome(dark ? DARK_GROUND : LIGHT_GROUND, dark);
        call.resolve();
    }

    @PluginMethod
    public void takeOpenRequest(PluginCall call) {
        String[] asked = openRequest;
        openRequest = null;
        if (asked == null) {
            call.resolve();
            return;
        }
        JSObject result = new JSObject();
        result.put("origin", asked[0]);
        result.put("path", asked[1]);
        call.resolve(result);
    }
}
