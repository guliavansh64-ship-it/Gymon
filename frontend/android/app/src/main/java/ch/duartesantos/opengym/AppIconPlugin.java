package ch.duartesantos.opengym;

import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The home-screen icon (Settings → Look & Home → App icon, lib/app-icon.js, and automatic seasonal
 * GymOn calendar switching via SeasonalLogo). Android has no API for it: each icon is a launcher
 * activity-alias (AppIcons), and switching enables the chosen one and disables the rest.
 *
 * The switch waits until the app goes to the background. Disabling the alias the running task was
 * started from closes the app on several Android versions even with DONT_KILL_APP, so the choice
 * is kept in this phone's preferences and applied in handleOnStop / MainActivity.onStop.
 */
@CapacitorPlugin(name = "AppIcon")
public class AppIconPlugin extends Plugin {
    private static final String TAG = "AppIconPlugin";
    private static final String PREFS = "opengym_app_icon";
    private static final String PENDING = "pending";

    @PluginMethod
    public void getIcon(PluginCall call) {
        Context ctx = getContext();
        String pending = prefs(ctx).getString(PENDING, null);
        JSObject r = new JSObject();
        r.put("supported", true);
        r.put("name", pending != null ? pending : current(ctx));
        r.put("pending", pending != null);
        call.resolve(r);
    }

    @PluginMethod
    public void setIcon(PluginCall call) {
        String name = call.getString("name");
        String target = AppIcons.effectiveAliasFor(name);
        if (target == null) {
            call.reject("unknown icon");
            return;
        }
        Context ctx = getContext();
        // Picking the icon already on the home screen again just drops a pending switch.
        boolean later = !target.equals(currentAlias(ctx));
        if (later) prefs(ctx).edit().putString(PENDING, name).apply();
        else prefs(ctx).edit().remove(PENDING).apply();
        JSObject r = new JSObject();
        r.put("name", name);
        r.put("later", later);
        call.resolve(r);
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        applyPendingIfAny(getContext());
    }

    /** Queues a seasonal launcher switch for the next background transition when needed. */
    static void queueSeasonal(Context ctx, String logoId) {
        if (ctx == null || logoId == null) return;
        String target = AppIcons.effectiveAliasFor(logoId);
        if (target == null) return;
        if (target.equals(currentAlias(ctx))) {
            String pending = prefs(ctx).getString(PENDING, null);
            if (logoId.equals(pending)) prefs(ctx).edit().remove(PENDING).apply();
            return;
        }
        prefs(ctx).edit().putString(PENDING, logoId).apply();
    }

    /** Consumes and applies any queued launcher alias switch (safe in background / onStop). */
    static void applyPendingIfAny(Context ctx) {
        if (ctx == null) return;
        SharedPreferences p = prefs(ctx);
        String pending = p.getString(PENDING, null);
        if (pending == null) return;
        p.edit().remove(PENDING).apply();
        apply(ctx, pending);
    }

    /** Immediately applies today's seasonal icon from a background receiver (boot / package update). */
    static void applySeasonalImmediate(Context ctx) {
        if (ctx == null) return;
        String id = SeasonalLogo.resolveCurrentId();
        String target = AppIcons.effectiveAliasFor(id);
        if (target == null) return;
        if (!target.equals(currentAlias(ctx))) {
            prefs(ctx).edit().remove(PENDING).apply();
            apply(ctx, id);
        }
    }

    private static void apply(Context ctx, String id) {
        String target = AppIcons.effectiveAliasFor(id);
        if (target == null) return;
        PackageManager pm = ctx.getPackageManager();
        try {
            // The new entry first, so the launcher never sees the app without one.
            pm.setComponentEnabledSetting(component(ctx, target), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            for (String alias : AppIcons.ALL_ALIASES) {
                if (alias.equals(target)) continue;
                pm.setComponentEnabledSetting(component(ctx, alias), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "could not switch the launcher icon", e);
        }
    }

    /** The enabled activity-alias name on the launcher, defaulting to IconDefault. */
    static String currentAlias(Context ctx) {
        PackageManager pm = ctx.getPackageManager();
        for (String alias : AppIcons.ALL_ALIASES) {
            if (pm.getComponentEnabledSetting(component(ctx, alias)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                return alias;
            }
        }
        return "IconDefault";
    }

    /** The icon id the launcher shows now, across both seasonal and legacy aliases. */
    private static String current(Context ctx) {
        PackageManager pm = ctx.getPackageManager();
        boolean[] byHand = new boolean[AppIcons.ALL_ALIASES.length];
        for (int i = 0; i < byHand.length; i++) {
            byHand[i] = pm.getComponentEnabledSetting(component(ctx, AppIcons.ALL_ALIASES[i])) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
        }
        return AppIcons.currentAll(byHand);
    }

    // The package is the applicationId (".test" on the debug build), the class part the manifest's
    // namespace, which is MainActivity's package whatever the build.
    private static ComponentName component(Context ctx, String alias) {
        Package pkg = MainActivity.class.getPackage();
        String ns = pkg != null ? pkg.getName() : "ch.duartesantos.opengym";
        return new ComponentName(ctx, ns + "." + alias);
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
