package app.zettabot.shell;

import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * The lock: a plain cover over the app's window. With the lock on, the window is marked secure (the app switcher and screenshots show
 * nothing), the cover goes up whenever the app leaves the foreground and comes down after the phone's own face, fingerprint or
 * screen-lock check, which is asked at launch and after a minute away.
 */
final class LockCover {

    private static final long GRACE_MS = 60_000;
    private static final int CHECKS =
        BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL;

    private final AppCompatActivity activity;
    private final ShellStore store;
    private FrameLayout cover;
    private long leftAt = -1;
    private boolean unlocked = false;
    private boolean asking = false;

    LockCover(AppCompatActivity activity, ShellStore store) {
        this.activity = activity;
        this.store = store;
    }

    void start() {
        lockChanged();
    }

    /** Applies the choice to the window: with the lock on nothing of the app appears in the app switcher or a screenshot. */
    void lockChanged() {
        activity.runOnUiThread(() -> {
            if (on()) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                lower();
            }
            // Turning it on happens right after a check, so the app stays open.
            unlocked = true;
        });
    }

    private boolean on() {
        return "biometric".equals(store.lock());
    }

    void onPause() {
        // The system's own check also pauses the app: that is not leaving.
        if (!on() || asking) return;
        if (leftAt < 0) leftAt = System.currentTimeMillis();
        raise();
    }

    void onResume() {
        if (!on()) {
            lower();
            return;
        }
        if (asking) return;
        boolean firstRun = leftAt < 0 && cover == null && !everResumed;
        everResumed = true;
        long away = leftAt < 0 ? 0 : System.currentTimeMillis() - leftAt;
        leftAt = -1;
        if (!firstRun && unlocked && away < GRACE_MS) {
            lower();
            return;
        }
        unlocked = false;
        raise();
        ask();
    }

    private boolean everResumed = false;

    private void ask() {
        asking = true;
        authenticate(activity, ok -> {
            asking = false;
            if (ok) {
                unlocked = true;
                lower();
            }
        });
    }

    private void raise() {
        if (cover != null) return;
        FrameLayout view = new FrameLayout(activity);
        // The splash's ground, and the app's main colour on the button.
        view.setBackgroundColor(Color.parseColor("#0f0f11"));
        view.setClickable(true);
        LinearLayout stack = new LinearLayout(activity);
        stack.setOrientation(LinearLayout.VERTICAL);
        stack.setGravity(Gravity.CENTER);
        TextView title = new TextView(activity);
        title.setText("Zetta");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 34);
        title.setTextColor(Color.parseColor("#ededf0"));
        title.setGravity(Gravity.CENTER);
        Button button = new Button(activity);
        button.setText(text("Unlock", "Desbloquear"));
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(Color.parseColor("#47c7a1")));
        button.setTextColor(Color.parseColor("#09090b"));
        button.setOnClickListener(v -> ask());
        stack.addView(title);
        stack.addView(button, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        view.addView(stack, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        activity.addContentView(view, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        cover = view;
    }

    private void lower() {
        if (cover == null) return;
        ((ViewGroup) cover.getParent()).removeView(cover);
        cover = null;
    }

    /** The app's own two languages, for the few words the native side shows. */
    static String text(String english, String portuguese) {
        return Locale.getDefault().getLanguage().equals("pt") ? portuguese : english;
    }

    /** "none", "face", "fingerprint" or "passcode": what this phone can check. */
    static String biometry(Context context) {
        if (BiometricManager.from(context).canAuthenticate(CHECKS) != BiometricManager.BIOMETRIC_SUCCESS) return "none";
        if (BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK) != BiometricManager.BIOMETRIC_SUCCESS) return "passcode";
        PackageManager pm = context.getPackageManager();
        if (pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT)) return "fingerprint";
        if (pm.hasSystemFeature(PackageManager.FEATURE_FACE)) return "face";
        return "passcode";
    }

    static void authenticate(AppCompatActivity activity, Consumer<Boolean> done) {
        if (BiometricManager.from(activity).canAuthenticate(CHECKS) != BiometricManager.BIOMETRIC_SUCCESS) {
            done.accept(false);
            return;
        }
        BiometricPrompt prompt = new BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    done.accept(true);
                }

                @Override
                public void onAuthenticationError(int code, CharSequence message) {
                    done.accept(false);
                }
            }
        );
        prompt.authenticate(
            new BiometricPrompt.PromptInfo.Builder()
                .setTitle(text("Unlock Zetta", "Desbloquear o Zetta"))
                .setAllowedAuthenticators(CHECKS)
                .build()
        );
    }
}
