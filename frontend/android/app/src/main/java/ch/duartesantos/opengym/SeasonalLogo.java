package ch.duartesantos.opengym;

import android.content.Context;
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Resolves the active GymOn seasonal/festival logo from the local calendar date, matching
 * frontend/src/lib/gymon-logos.js (GYMON_LOGOS) in exact priority order:
 *   1. Specific festivals (Christmas, New Year, Valentine's Day, Independence Day, Halloween, Eid,
 *      Mahashivratri, Holi, Raksha Bandhan, Ganesh Chaturthi, Navratri, Diwali)
 *   2. Broad seasons (Winter, Summer, Monsoon)
 *   3. Default
 */
final class SeasonalLogo {
    private SeasonalLogo() {}

    private static final String[] MAHASHIVRATRI_DATES = {
        "2025-02-26", "2026-02-15", "2027-03-06", "2028-02-23",
        "2029-02-11", "2030-03-02", "2031-02-20", "2032-03-09",
    };

    private static final String[] HOLI_DATES = {
        "2025-03-14", "2026-03-04", "2027-03-22", "2028-03-11",
        "2029-02-28", "2030-03-19", "2031-03-09", "2032-03-27",
    };

    private static final String[] RAKSHA_BANDHAN_DATES = {
        "2025-08-09", "2026-08-28", "2027-08-17", "2028-08-05",
        "2029-08-24", "2030-08-13", "2031-08-02", "2032-08-21",
    };

    private static final String[][] GANESH_CHATURTHI_RANGES = {
        {"2025-08-27", "2025-09-06"},
        {"2026-09-14", "2026-09-24"},
        {"2027-09-04", "2027-09-14"},
        {"2028-08-23", "2028-09-02"},
        {"2029-09-11", "2029-09-21"},
        {"2030-09-01", "2030-09-11"},
        {"2031-08-21", "2031-08-31"},
        {"2032-09-08", "2032-09-18"},
    };

    private static final String[][] NAVRATRI_RANGES = {
        {"2025-09-22", "2025-10-01"},
        {"2026-10-11", "2026-10-19"},
        {"2027-10-01", "2027-10-09"},
        {"2028-09-19", "2028-09-27"},
        {"2029-10-08", "2029-10-16"},
        {"2030-09-27", "2030-10-06"},
        {"2031-10-16", "2031-10-24"},
        {"2032-10-04", "2032-10-13"},
    };

    private static final String[][] DIWALI_RANGES = {
        {"2025-10-18", "2025-10-22"},
        {"2026-11-06", "2026-11-10"},
        {"2027-10-27", "2027-10-31"},
        {"2028-10-15", "2028-10-19"},
        {"2029-11-03", "2029-11-07"},
        {"2030-10-24", "2030-10-28"},
        {"2031-11-12", "2031-11-16"},
        {"2032-10-31", "2032-11-04"},
    };

    // Fallback Eid dates if an older runtime or JVM test lacks android.icu.util.IslamicCalendar.
    private static final String[][] EID_FALLBACK_RANGES = {
        {"2025-03-30", "2025-04-01"}, {"2025-06-06", "2025-06-08"},
        {"2026-03-20", "2026-03-22"}, {"2026-05-27", "2026-05-29"},
        {"2027-03-09", "2027-03-11"}, {"2027-05-16", "2027-05-18"},
        {"2028-02-27", "2028-02-29"}, {"2028-05-05", "2028-05-07"},
    };

    static String resolveCurrentId() {
        return resolveForCalendar(Calendar.getInstance());
    }

    static String resolveForCalendar(Calendar cal) {
        if (cal == null) return "default";
        return resolveForDate(
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1,
            cal.get(Calendar.DAY_OF_MONTH)
        );
    }

    /** Resolves the logo id for a local Gregorian date (month is 1..12, day is 1..31). */
    static String resolveForDate(int year, int month, int day) {
        // Specific festivals first (exact priority order from gymon-logos.js).
        if (inMonthDayRange(12, 12, 12, 26, month, day)) return "christmas";
        if (inMonthDayRange(12, 27, 1, 7, month, day)) return "new-year";
        if (inMonthDayRange(2, 14, 2, 14, month, day)) return "valentines-day";
        if (inMonthDayRange(8, 15, 8, 15, month, day)) return "independence-day";
        if (inMonthDayRange(10, 31, 10, 31, month, day)) return "halloween";
        if (isEidDate(year, month, day)) return "eid";
        if (nearSingleDates(MAHASHIVRATRI_DATES, year, month, day, 1)) return "mahashivratri";
        if (nearSingleDates(HOLI_DATES, year, month, day, 1)) return "holi";
        if (nearSingleDates(RAKSHA_BANDHAN_DATES, year, month, day, 1)) return "raksha-bandhan";
        if (inIsoRanges(GANESH_CHATURTHI_RANGES, year, month, day)) return "ganesh-chaturthi";
        if (inIsoRanges(NAVRATRI_RANGES, year, month, day)) return "navratri";
        if (inIsoRanges(DIWALI_RANGES, year, month, day)) return "diwali";

        // Broad seasons next.
        if (inMonthDayRange(12, 1, 2, 29, month, day)) return "winter";
        if (inMonthDayRange(4, 1, 6, 30, month, day)) return "summer";
        if (inMonthDayRange(7, 1, 9, 30, month, day)) return "monsoon";

        return "default";
    }

    static int drawableResId(Context ctx, String logoId) {
        if (logoId == null) return R.drawable.gymon_logo_default;
        switch (logoId) {
            case "christmas": return R.drawable.gymon_logo_christmas;
            case "new-year": return R.drawable.gymon_logo_new_year;
            case "valentines-day": return R.drawable.gymon_logo_valentines_day;
            case "independence-day": return R.drawable.gymon_logo_independence_day;
            case "halloween": return R.drawable.gymon_logo_halloween;
            case "eid": return R.drawable.gymon_logo_eid;
            case "mahashivratri": return R.drawable.gymon_logo_mahashivratri;
            case "holi": return R.drawable.gymon_logo_holi;
            case "raksha-bandhan": return R.drawable.gymon_logo_raksha_bandhan;
            case "ganesh-chaturthi": return R.drawable.gymon_logo_ganesh_chaturthi;
            case "navratri": return R.drawable.gymon_logo_navratri;
            case "diwali": return R.drawable.gymon_logo_diwali;
            case "winter": return R.drawable.gymon_logo_winter;
            case "summer": return R.drawable.gymon_logo_summer;
            case "monsoon": return R.drawable.gymon_logo_monsoon;
            default: return R.drawable.gymon_logo_default;
        }
    }

    private static boolean inMonthDayRange(int fromMonth, int fromDay, int toMonth, int toDay, int month, int day) {
        int x = month * 100 + day;
        int a = fromMonth * 100 + fromDay;
        int b = toMonth * 100 + toDay;
        return a <= b ? (x >= a && x <= b) : (x >= a || x <= b);
    }

    private static String localIso(int year, int month, int day) {
        return String.format(Locale.US, "%04d-%02d-%02d", year, month, day);
    }

    private static boolean inIsoRanges(String[][] ranges, int year, int month, int day) {
        String iso = localIso(year, month, day);
        for (String[] range : ranges) {
            if (iso.compareTo(range[0]) >= 0 && iso.compareTo(range[1]) <= 0) return true;
        }
        return false;
    }

    private static long utcEpochDay(int year, int month, int day) {
        Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        cal.clear();
        cal.set(year, month - 1, day, 12, 0, 0);
        return cal.getTimeInMillis() / 86_400_000L;
    }

    private static boolean nearSingleDates(String[] dates, int year, int month, int day, int padDays) {
        long cur = utcEpochDay(year, month, day);
        for (String iso : dates) {
            int y = Integer.parseInt(iso.substring(0, 4));
            int m = Integer.parseInt(iso.substring(5, 7));
            int d = Integer.parseInt(iso.substring(8, 10));
            long target = utcEpochDay(y, m, d);
            if (Math.abs(cur - target) <= padDays) return true;
        }
        return false;
    }

    static boolean isEidDate(int year, int month, int day) {
        try {
            Calendar greg = Calendar.getInstance();
            greg.clear();
            greg.set(year, month - 1, day, 12, 0, 0);
            android.icu.util.TimeZone icuTz = android.icu.util.TimeZone.getTimeZone(greg.getTimeZone().getID());
            android.icu.util.IslamicCalendar hijri = new android.icu.util.IslamicCalendar(icuTz);
            hijri.setCalculationType(android.icu.util.IslamicCalendar.CalculationType.ISLAMIC_UMALQURA);
            hijri.setTimeInMillis(greg.getTimeInMillis());
            int hMonth = hijri.get(android.icu.util.Calendar.MONTH);
            int hDay = hijri.get(android.icu.util.Calendar.DAY_OF_MONTH);
            // 1–3 Shawwal (Eid al-Fitr) and 10–12 Dhu al-Hijjah (Eid al-Adha).
            if ((hMonth == android.icu.util.IslamicCalendar.SHAWWAL && hDay >= 1 && hDay <= 3)
                    || (hMonth == android.icu.util.IslamicCalendar.DHU_AL_HIJJAH && hDay >= 10 && hDay <= 12)) {
                return true;
            }
            if (hDay > 0) return false;
        } catch (Throwable ignored) {
            // Fallback below (older runtime or JVM unit-test android.jar stub).
        }
        return inIsoRanges(EID_FALLBACK_RANGES, year, month, day);
    }
}
