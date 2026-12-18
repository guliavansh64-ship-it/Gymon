package ch.duartesantos.opengym;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class SeasonalLogoTest {
    @Test
    public void resolvesKeyFestivalsAndSeasons() {
        assertEquals("christmas", SeasonalLogo.resolveForDate(2026, 12, 14));
        assertEquals("christmas", SeasonalLogo.resolveForDate(2026, 12, 25));
        assertEquals("new-year", SeasonalLogo.resolveForDate(2026, 12, 31));
        assertEquals("new-year", SeasonalLogo.resolveForDate(2027, 1, 2));
        assertEquals("valentines-day", SeasonalLogo.resolveForDate(2026, 2, 14));
        assertEquals("independence-day", SeasonalLogo.resolveForDate(2026, 8, 15));
        assertEquals("halloween", SeasonalLogo.resolveForDate(2026, 10, 31));
        assertEquals("diwali", SeasonalLogo.resolveForDate(2026, 11, 8));
        assertEquals("holi", SeasonalLogo.resolveForDate(2026, 3, 4));
        assertEquals("winter", SeasonalLogo.resolveForDate(2026, 1, 20));
        assertEquals("summer", SeasonalLogo.resolveForDate(2026, 5, 10));
        assertEquals("monsoon", SeasonalLogo.resolveForDate(2026, 8, 1));
        assertEquals("default", SeasonalLogo.resolveForDate(2026, 3, 18));
    }
}
