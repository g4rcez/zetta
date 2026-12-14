package app.zettabot.shell;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * What the app keeps on the phone: the server list (written only by the launcher), the origins the window may show, and the lock
 * choice. It lives in the app's private preferences, which no page can read; pages reach it only through {@link ZettaPlugin}.
 */
final class ShellStore {

    private final SharedPreferences prefs;
    private volatile Set<String> origins;

    ShellStore(Context context) {
        prefs = context.getSharedPreferences("zetta-shell", Context.MODE_PRIVATE);
        origins = Collections.unmodifiableSet(new HashSet<>(prefs.getStringSet("origins", Collections.emptySet())));
    }

    String serversJson() {
        return prefs.getString("servers", null);
    }

    /** The https origins of the servers on the list. The window's main frame may show these and the launcher, nothing else. */
    Set<String> origins() {
        return origins;
    }

    void save(String serversJson, List<String> wanted) {
        Set<String> clean = new HashSet<>();
        for (String text : wanted) {
            String origin = normalize(text);
            if (origin != null) clean.add(origin);
        }
        prefs.edit().putString("servers", serversJson).putStringSet("origins", clean).apply();
        origins = Collections.unmodifiableSet(clean);
    }

    /** "off" or "biometric". */
    String lock() {
        return "biometric".equals(prefs.getString("lock", "off")) ? "biometric" : "off";
    }

    void setLock(String lock) {
        prefs.edit().putString("lock", "biometric".equals(lock) ? "biometric" : "off").apply();
    }

    boolean allows(Uri uri) {
        String origin = originOf(uri);
        return origin != null && origins.contains(origin);
    }

    /** {@code https://host[:port]} of an address, or null for anything that is not https or carries a user name. */
    static String normalize(String text) {
        if (text == null) return null;
        try {
            return originOf(Uri.parse(text));
        } catch (RuntimeException e) {
            return null;
        }
    }

    static String originOf(Uri uri) {
        if (uri == null || uri.getScheme() == null || !"https".equals(uri.getScheme().toLowerCase(Locale.ROOT))) return null;
        String host = uri.getHost();
        if (host == null || host.isEmpty() || uri.getUserInfo() != null) return null;
        host = host.toLowerCase(Locale.ROOT);
        // An IPv6 address is written in brackets in an origin.
        if (host.contains(":") && !host.startsWith("[")) host = "[" + host + "]";
        int port = uri.getPort();
        return port == -1 || port == 443 ? "https://" + host : "https://" + host + ":" + port;
    }
}
