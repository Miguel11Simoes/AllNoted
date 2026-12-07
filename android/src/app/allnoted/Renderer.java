package app.allnoted;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.text.TextPaint;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.DateFormatSymbols;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/** Draws the AllNoted month calendar (same look as the Home page) into a bitmap. */
final class Renderer {
    private Renderer() {}

    static final class Palette {
        final int surface, border, text, text2, muted, good, bad, warn;

        Palette(String surface, String border, String text, String text2, String muted, String good, String bad, String warn) {
            this.surface = Color.parseColor(surface);
            this.border = Color.parseColor(border);
            this.text = Color.parseColor(text);
            this.text2 = Color.parseColor(text2);
            this.muted = Color.parseColor(muted);
            this.good = Color.parseColor(good);
            this.bad = Color.parseColor(bad);
            this.warn = Color.parseColor(warn);
        }
    }

    // Same values as the app themes (src/styles.css).
    static Palette palette(String theme) {
        switch (theme == null ? "" : theme) {
            case "midnight":
                return new Palette("#121929", "#212c44", "#e6eaf3", "#aeb7cc", "#7884a0", "#3fb67f", "#e5675f", "#d9a03f");
            case "black":
                return new Palette("#0b0b0c", "#1f1f22", "#ededef", "#b0b0b6", "#76767e", "#3fb67f", "#e5675f", "#d9a03f");
            case "light":
                return new Palette("#ffffff", "#e3e3e7", "#18181b", "#45454d", "#75757f", "#1f8a5b", "#c9423a", "#b7791f");
            case "paper":
                return new Palette("#fbf9f5", "#e2ddd2", "#24211c", "#4a453c", "#7d766a", "#3b7d4f", "#b84a3c", "#a8741b");
            default:
                return new Palette("#18191c", "#2a2b30", "#ececee", "#b4b5bc", "#7f818b", "#3fb67f", "#e5675f", "#d9a03f");
        }
    }

    /**
     * @param data   cached /api/widget response (may be null)
     * @param wDp    widget width in dp
     * @param hDp    widget height in dp
     * @param d      pixels per dp for the bitmap
     * @param status small text for the header (null = none)
     */
    static Bitmap render(JSONObject data, int wDp, int hDp, float d, String status) {
        int W = Math.max(1, Math.round(wDp * d));
        int H = Math.max(1, Math.round(hDp * d));
        Bitmap bmp = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);

        String theme = data != null ? data.optString("theme", "dark") : "dark";
        String lang = data != null ? data.optString("lang", "en") : Locale.getDefault().getLanguage();
        int weekStart = data != null ? data.optInt("weekStart", 1) : 1;
        int accent = parseColor(data != null ? data.optString("accent", "#5e6ad2") : "#5e6ad2", Color.parseColor("#5e6ad2"));
        JSONObject days = data != null ? data.optJSONObject("days") : null;
        Palette pal = palette(theme);
        Locale locale = "pt".equals(lang) ? new Locale("pt", "PT") : Locale.ENGLISH;

        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);

        // Card.
        RectF card = new RectF(0.5f * d, 0.5f * d, W - 0.5f * d, H - 0.5f * d);
        float radius = 18 * d;
        p.setColor(pal.surface);
        c.drawRoundRect(card, radius, radius, p);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(Math.max(1f, d));
        p.setColor(pal.border);
        c.drawRoundRect(card, radius, radius, p);
        p.setStyle(Paint.Style.FILL);

        float pad = 12 * d;
        Calendar now = Calendar.getInstance();
        String todayKey = key(now);

        // Header: month + year, optional status on the right.
        String month = new SimpleDateFormat("LLLL", locale).format(now.getTime());
        String title = cap(month) + " " + now.get(Calendar.YEAR);
        tp.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        tp.setTextSize(15 * d);
        tp.setColor(pal.text);
        tp.setLetterSpacing(-0.01f);
        float headBase = pad + 15 * d;
        c.drawText(title, pad + 2 * d, headBase, tp);
        if (status != null && !status.isEmpty()) {
            tp.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL));
            tp.setTextSize(10 * d);
            tp.setColor(pal.muted);
            tp.setLetterSpacing(0f);
            float sw = tp.measureText(status);
            c.drawText(status, W - pad - 2 * d - sw, headBase - 2 * d, tp);
        }

        // Grid geometry.
        Calendar first = (Calendar) now.clone();
        first.set(Calendar.DAY_OF_MONTH, 1);
        int firstDow = first.get(Calendar.DAY_OF_WEEK) - 1; // 0 = Sunday
        int offset = (firstDow - weekStart + 7) % 7;
        int daysInMonth = now.getActualMaximum(Calendar.DAY_OF_MONTH);
        int rows = offset + daysInMonth > 35 ? 6 : 5;

        float gl = pad, gr = W - pad;
        float wdTop = headBase + 10 * d;
        float wdH = 18 * d;
        float gt = wdTop + wdH, gb = H - pad;
        float cw = (gr - gl) / 7f, ch = (gb - gt) / rows;

        // Weekday labels.
        String[] sw = new DateFormatSymbols(locale).getShortWeekdays(); // 1 = Sunday
        tp.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        tp.setTextSize(8.5f * d);
        tp.setLetterSpacing(0.08f);
        tp.setColor(pal.muted);
        for (int i = 0; i < 7; i++) {
            String w = sw[((weekStart + i) % 7) + 1].replace(".", "");
            w = (w.length() > 3 ? w.substring(0, 3) : w).toUpperCase(locale);
            c.drawText(w, gl + i * cw + 5 * d, wdTop + 12 * d, tp);
        }
        tp.setLetterSpacing(0f);

        // Grid frame and lines.
        RectF frame = new RectF(gl, gt, gr, gb);
        float fr = 7 * d;
        Path clip = new Path();
        clip.addRoundRect(frame, fr, fr, Path.Direction.CW);
        p.setColor(pal.border);
        p.setStrokeWidth(Math.max(1f, d * 0.75f));
        for (int r = 1; r < rows; r++) c.drawLine(gl, gt + r * ch, gr, gt + r * ch, p);
        for (int i = 1; i < 7; i++) c.drawLine(gl + i * cw, gt, gl + i * cw, gb, p);
        p.setStyle(Paint.Style.STROKE);
        c.drawRoundRect(frame, fr, fr, p);
        p.setStyle(Paint.Style.FILL);

        // Cells.
        Calendar day = (Calendar) first.clone();
        day.add(Calendar.DAY_OF_MONTH, -offset);
        for (int i = 0; i < rows * 7; i++) {
            float cx = gl + (i % 7) * cw, cy = gt + (i / 7) * ch;
            String k = key(day);
            boolean inMonth = day.get(Calendar.MONTH) == now.get(Calendar.MONTH);
            int save = inMonth ? c.save() : c.saveLayerAlpha(cx, cy, cx + cw, cy + ch, 120);

            // Day number (today: accent pill).
            String num = String.valueOf(day.get(Calendar.DAY_OF_MONTH));
            boolean isToday = k.equals(todayKey);
            tp.setTextSize(10.5f * d);
            tp.setTypeface(Typeface.create(isToday ? "sans-serif" : "sans-serif-medium", isToday ? Typeface.BOLD : Typeface.NORMAL));
            float nx = cx + 6 * d, ny = cy + 15 * d;
            if (isToday) {
                float tw = tp.measureText(num);
                float pw = Math.max(18 * d, tw + 9 * d);
                p.setColor(accent);
                RectF pill = new RectF(cx + 3 * d, cy + 3.5f * d, cx + 3 * d + pw, cy + 3.5f * d + 16 * d);
                c.drawRoundRect(pill, 5 * d, 5 * d, p);
                tp.setColor(Color.WHITE);
                c.drawText(num, pill.centerX() - tw / 2f, ny, tp);
            } else {
                tp.setColor(inMonth ? pal.text : pal.muted);
                c.drawText(num, nx, ny, tp);
            }

            JSONArray items = days != null ? days.optJSONArray(k) : null;
            if (items != null && items.length() > 0) drawItems(c, p, tp, items, cx, cy, cw, ch, d, pal, accent);

            c.restoreToCount(save);
            day.add(Calendar.DAY_OF_MONTH, 1);
        }
        return bmp;
    }

    private static void drawItems(Canvas c, Paint p, TextPaint tp, JSONArray items, float cx, float cy, float cw, float ch,
                                  float d, Palette pal, int accent) {
        float chipH = 13 * d, gap = 2 * d, inset = 3 * d;
        float top = cy + 22 * d;
        float avail = cy + ch - 3 * d - top;
        int fit = (int) Math.floor((avail + gap) / (chipH + gap));
        int n = items.length();

        if (cw >= 34 * d && fit >= 1) {
            int shown = Math.min(n, fit);
            float y = top;
            for (int i = 0; i < shown; i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                drawChip(c, p, tp, it.optString("k"), it.optString("t"), cx + inset, y, cx + cw - inset, y + chipH, d, pal, accent);
                y += chipH + gap;
            }
            if (n > shown) {
                // "+N" on the day-number line, right-aligned.
                String more = "+" + (n - shown);
                tp.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
                tp.setTextSize(8.5f * d);
                tp.setColor(pal.muted);
                c.drawText(more, cx + cw - 5 * d - tp.measureText(more), cy + 14.5f * d, tp);
            }
            return;
        }

        // Too small for text: one mini bar per kind.
        Set<String> kinds = new LinkedHashSet<>();
        for (int i = 0; i < n; i++) {
            JSONObject it = items.optJSONObject(i);
            if (it != null) kinds.add(it.optString("k"));
        }
        float bw = 7 * d, bh = 3.5f * d;
        List<String> list = new ArrayList<>(kinds);
        float total = list.size() * bw + (list.size() - 1) * 2 * d;
        float x = cx + (cw - total) / 2f, y = cy + ch - 6 * d - bh;
        for (String k : list) {
            RectF r = new RectF(x, y, x + bw, y + bh);
            if ("done".equals(k)) {
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(d);
                p.setColor(pal.good);
                c.drawRoundRect(r, 1.5f * d, 1.5f * d, p);
                p.setStyle(Paint.Style.FILL);
            } else {
                p.setColor(kindColor(k, pal, accent));
                c.drawRoundRect(r, 1.5f * d, 1.5f * d, p);
            }
            x += bw + 2 * d;
        }
    }

    private static void drawChip(Canvas c, Paint p, TextPaint tp, String kind, String title, float l, float t, float r, float b,
                                 float d, Palette pal, int accent) {
        int col = kindColor(kind, pal, accent);
        RectF rect = new RectF(l, t, r, b);
        float rad = 3 * d;
        boolean done = "done".equals(kind);
        if (done) {
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(Math.max(1f, 0.8f * d));
            p.setColor(withAlpha(col, 150));
            RectF in = new RectF(l + 0.4f * d, t + 0.4f * d, r - 0.4f * d, b - 0.4f * d);
            c.drawRoundRect(in, rad, rad, p);
            p.setStyle(Paint.Style.FILL);
        } else {
            p.setColor(withAlpha(col, 44));
            c.drawRoundRect(rect, rad, rad, p);
            int s = c.save();
            Path clip = new Path();
            clip.addRoundRect(rect, rad, rad, Path.Direction.CW);
            c.clipPath(clip);
            p.setColor(col);
            c.drawRect(l, t, l + 2 * d, b, p);
            c.restoreToCount(s);
        }
        tp.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        tp.setTextSize(8.5f * d);
        tp.setColor(done ? pal.text2 : pal.text);
        tp.setStrikeThruText(done);
        float tx = l + 5 * d, maxW = r - tx - 2 * d;
        if (maxW > 4 * d) {
            CharSequence s = TextUtils.ellipsize(title == null || title.isEmpty() ? "—" : title, tp, maxW, TextUtils.TruncateAt.END);
            c.drawText(s, 0, s.length(), tx, t + (b - t) / 2f + tp.getTextSize() * 0.36f, tp);
        }
        tp.setStrikeThruText(false);
    }

    static int kindColor(String k, Palette pal, int accent) {
        switch (k == null ? "" : k) {
            case "late":
                return pal.bad;
            case "done":
                return pal.good;
            case "meet":
                return pal.warn;
            case "note":
                return pal.muted;
            default:
                return accent;
        }
    }

    private static int withAlpha(int color, int alpha) {
        return (color & 0x00ffffff) | (alpha << 24);
    }

    private static int parseColor(String s, int fallback) {
        try {
            return Color.parseColor(s);
        } catch (Exception e) {
            return fallback;
        }
    }

    static String key(Calendar c) {
        return String.format(Locale.ROOT, "%04d-%02d-%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH));
    }

    private static String cap(String s) {
        return s.isEmpty() ? s : s.substring(0, 1).toUpperCase() + s.substring(1);
    }
}
