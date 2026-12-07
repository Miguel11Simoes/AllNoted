package app.allnoted;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;

/** Home-screen widget: the AllNoted month calendar. Tapping it opens the AllNoted app. */
public class CalendarWidget extends AppWidgetProvider {
    static final String ACTION_REFRESH = "app.allnoted.REFRESH";
    static final String PREFS = "allnoted";

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        renderAll(ctx);
        refreshAsync(ctx, goAsync());
        scheduleMidnight(ctx);
        Notifier.syncAsync(ctx);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context ctx, AppWidgetManager mgr, int id, Bundle opts) {
        renderOne(ctx, mgr, id);
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (ACTION_REFRESH.equals(intent.getAction())) {
            renderAll(ctx);
            refreshAsync(ctx, goAsync());
            scheduleMidnight(ctx);
            return;
        }
        super.onReceive(ctx, intent);
    }

    @Override
    public void onDisabled(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(refreshIntent(ctx));
    }

    // ---------- data ----------

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String server(Context ctx) {
        String s = prefs(ctx).getString("server", Config.DEFAULT_SERVER);
        s = s == null ? "" : s.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    static void refreshAsync(Context ctx, PendingResult pending) {
        final Context app = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                fetch(app);
            } catch (Exception ignored) {
                // fetch() records the failure; the widget keeps showing the cached month.
            } finally {
                renderAll(app);
                if (pending != null) pending.finish();
            }
        }).start();
    }

    /** Downloads the month summary. Returns the number of days with content. */
    static int fetch(Context ctx) throws Exception {
        SharedPreferences sp = prefs(ctx);
        Calendar now = Calendar.getInstance();
        String month = String.format(Locale.ROOT, "%04d-%02d", now.get(Calendar.YEAR), now.get(Calendar.MONTH) + 1);
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(server(ctx) + "/api/widget?month=" + month).openConnection();
            con.setConnectTimeout(8000);
            con.setReadTimeout(8000);
            con.setRequestProperty("Accept", "application/json");
            int code = con.getResponseCode();
            if (code != 200) throw new Exception("HTTP " + code);
            InputStream in = con.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            String body = out.toString("UTF-8");
            JSONObject json = new JSONObject(body); // validate
            sp.edit().putString("data", body).putLong("fetchedAt", System.currentTimeMillis()).putBoolean("ok", true).remove("error").apply();
            JSONObject days = json.optJSONObject("days");
            return days == null ? 0 : days.length();
        } catch (Exception e) {
            sp.edit().putBoolean("ok", false).putString("error", String.valueOf(e.getMessage())).apply();
            throw e;
        } finally {
            if (con != null) con.disconnect();
        }
    }

    // ---------- drawing ----------

    static void renderAll(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, CalendarWidget.class));
        for (int id : ids) renderOne(ctx, mgr, id);
    }

    static void renderOne(Context ctx, AppWidgetManager mgr, int id) {
        SharedPreferences sp = prefs(ctx);
        JSONObject data = null;
        try {
            String s = sp.getString("data", null);
            if (s != null) data = new JSONObject(s);
        } catch (Exception ignored) {
        }

        boolean pt = data != null ? "pt".equals(data.optString("lang")) : "pt".equals(Locale.getDefault().getLanguage());
        String status = null;
        if (data == null) {
            status = sp.contains("ok") ? (pt ? "Sem ligação ao PC" : "Can't reach the PC") : (pt ? "A ligar…" : "Connecting…");
        } else if (!sp.getBoolean("ok", true)) {
            String time = DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(sp.getLong("fetchedAt", 0)));
            status = (pt ? "Offline · " : "Offline · ") + time;
        }

        int[] size = sizeDp(ctx, mgr.getAppWidgetOptions(id));
        float density = ctx.getResources().getDisplayMetrics().density;
        // Keep the bitmap within a safe size for the launcher (RemoteViews bitmap limits).
        float maxPx = 900_000f;
        float scale = Math.min(density, (float) Math.sqrt(maxPx / Math.max(1, size[0] * size[1])));

        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                Bitmap bmp = Renderer.render(data, size[0], size[1], scale, status);
                RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget);
                rv.setImageViewBitmap(R.id.calendar, bmp);
                PendingIntent open = openApp(ctx);
                rv.setOnClickPendingIntent(R.id.root, open);
                rv.setOnClickPendingIntent(R.id.calendar, open);
                mgr.updateAppWidget(id, rv);
                return;
            } catch (RuntimeException e) {
                scale *= 0.65f; // bitmap too large for this launcher: retry smaller
            }
        }
    }

    /** Current widget size in dp (width, height). */
    static int[] sizeDp(Context ctx, Bundle o) {
        boolean portrait = ctx.getResources().getConfiguration().orientation != Configuration.ORIENTATION_LANDSCAPE;
        int w = 0, h = 0;
        if (Build.VERSION.SDK_INT >= 31 && o != null) {
            ArrayList<SizeF> sizes = o.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            if (sizes != null && !sizes.isEmpty()) {
                SizeF pick = sizes.get(0);
                for (SizeF s : sizes) {
                    if (portrait ? s.getWidth() < pick.getWidth() : s.getWidth() > pick.getWidth()) pick = s;
                }
                w = Math.round(pick.getWidth());
                h = Math.round(pick.getHeight());
            }
        }
        if ((w <= 0 || h <= 0) && o != null) {
            w = portrait ? o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) : o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH);
            h = portrait ? o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) : o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        }
        if (w <= 0 || h <= 0) {
            w = 320;
            h = 240;
        }
        return new int[]{w, h};
    }

    // ---------- intents ----------

    /** Opens AllNoted: the installed web app (WebAPK) if present, otherwise the browser. */
    static PendingIntent openApp(Context ctx) {
        return PendingIntent.getActivity(ctx, 1, openAppIntent(ctx), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static Intent openAppIntent(Context ctx) {
        return new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    static PendingIntent refreshIntent(Context ctx) {
        Intent i = new Intent(ctx, CalendarWidget.class).setAction(ACTION_REFRESH);
        return PendingIntent.getBroadcast(ctx, 2, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Redraw just after midnight so "today" moves even without a data change. */
    static void scheduleMidnight(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_MONTH, 1);
        c.set(Calendar.HOUR_OF_DAY, 0);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 30);
        am.set(AlarmManager.RTC, c.getTimeInMillis(), refreshIntent(ctx));
    }
}
