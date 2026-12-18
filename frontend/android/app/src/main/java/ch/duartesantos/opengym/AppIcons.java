package ch.duartesantos.opengym;

/**
 * The home-screen icons and the launcher entry each one is (AppIconPlugin). Every icon is an
 * activity-alias of MainActivity in AndroidManifest.xml with the MAIN/LAUNCHER filter, and exactly
 * one of them is enabled; the legacy ids and alias names are the ones in src/lib/app-icon-variants.js
 * (scripts/app-icons.mjs), and the 16 calendar-driven seasonal/festival logos live in
 * SEASONAL_IDS / SEASONAL_ALIASES (scripts/generate-gymon-icons.mjs). Plain Java, so JVM tests can
 * reach it.
 */
final class AppIcons {
    private AppIcons() {}

    static final String[] IDS = {"default", "light", "mono", "neon", "sky", "orange", "pink", "violet", "halloween", "christmas"};
    static final String[] ALIASES = {"IconDefault", "IconLight", "IconMono", "IconNeon", "IconSky", "IconOrange", "IconPink", "IconViolet", "IconHalloween", "IconChristmas"};

    static final String[] SEASONAL_IDS = {
        "default",
        "christmas",
        "new-year",
        "valentines-day",
        "independence-day",
        "halloween",
        "eid",
        "mahashivratri",
        "holi",
        "raksha-bandhan",
        "ganesh-chaturthi",
        "navratri",
        "diwali",
        "winter",
        "summer",
        "monsoon",
    };

    static final String[] SEASONAL_ALIASES = {
        "IconDefault",
        "IconGymonChristmas",
        "IconGymonNewYear",
        "IconGymonValentinesDay",
        "IconGymonIndependenceDay",
        "IconGymonHalloween",
        "IconGymonEid",
        "IconGymonMahashivratri",
        "IconGymonHoli",
        "IconGymonRakshaBandhan",
        "IconGymonGaneshChaturthi",
        "IconGymonNavratri",
        "IconGymonDiwali",
        "IconGymonWinter",
        "IconGymonSummer",
        "IconGymonMonsoon",
    };

    static final String[] ALL_ALIASES = buildAllAliases();

    private static String[] buildAllAliases() {
        // IconDefault is shared at index 0; append the 15 seasonal aliases + 9 non-default legacy aliases.
        String[] out = new String[SEASONAL_ALIASES.length + ALIASES.length - 1];
        System.arraycopy(SEASONAL_ALIASES, 0, out, 0, SEASONAL_ALIASES.length);
        System.arraycopy(ALIASES, 1, out, SEASONAL_ALIASES.length, ALIASES.length - 1);
        return out;
    }

    /** The legacy variant alias for an icon id, or null for an id not in IDS. */
    static String aliasFor(String id) {
        for (int i = 0; i < IDS.length; i++) if (IDS[i].equals(id)) return ALIASES[i];
        return null;
    }

    /** The seasonal GymOn alias for a calendar logo id, or null if not in SEASONAL_IDS. */
    static String seasonalAliasFor(String id) {
        for (int i = 0; i < SEASONAL_IDS.length; i++) if (SEASONAL_IDS[i].equals(id)) return SEASONAL_ALIASES[i];
        return null;
    }

    /** Resolves seasonal GymOn artwork first (e.g. christmas -> IconGymonChristmas), falling back to legacy variants. */
    static String effectiveAliasFor(String id) {
        String seasonal = seasonalAliasFor(id);
        return seasonal != null ? seasonal : aliasFor(id);
    }

    /** Reverse lookup from an activity-alias name (in SEASONAL_ALIASES or ALIASES) back to its id. */
    static String idForAlias(String alias) {
        if (alias == null) return "default";
        for (int i = 0; i < SEASONAL_ALIASES.length; i++) {
            if (SEASONAL_ALIASES[i].equals(alias)) return SEASONAL_IDS[i];
        }
        for (int i = 0; i < ALIASES.length; i++) {
            if (ALIASES[i].equals(alias)) return IDS[i];
        }
        return "default";
    }

    /**
     * The icon in use, from which aliases were enabled by hand (setComponentEnabledSetting); the
     * flags are in the order of ALIASES. Until the first switch none is, and the manifest's own
     * choice holds: the original.
     */
    static String current(boolean[] enabledByHand) {
        for (int i = 0; i < ALIASES.length && i < enabledByHand.length; i++) if (enabledByHand[i]) return IDS[i];
        return IDS[0];
    }

    /** The active icon id from enabled-by-hand flags ordered by ALL_ALIASES. */
    static String currentAll(boolean[] enabledByHand) {
        for (int i = 0; i < ALL_ALIASES.length && i < enabledByHand.length; i++) {
            if (enabledByHand[i]) return idForAlias(ALL_ALIASES[i]);
        }
        return "default";
    }
}
