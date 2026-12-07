package app.allnoted;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Deadline notifications. The PC sends the plan (/api/notify-plan: one reminder per open task, 24 h before its
 * deadline); the phone schedules them locally. A reminder stays until "Task completed" is tapped (or the task is
 * completed elsewhere); if it is swiped away it comes back silently.
 * Tasks with a due time also ring an alarm 1 h before and at the due time, unless the task is done by then.
 */
final class Notifier {
    static final String ACTION_NOTIFY = "app.allnoted.NOTIFY";
    static final String ACTION_SYNC = "app.allnoted.SYNC";
    static final String ACTION_DONE = "app.allnoted.DONE";
    static final String ACTION_DISMISSED = "app.allnoted.DISMISSED";
    static final String ACTION_ALARM = "app.allnoted.ALARM";
    static final String ACTION_ALARM_STOP = "app.allnoted.ALARM_STOP";
    private static final String ALARMS = "task_alarms";
    private static final String CHANNEL = "deadlines2";
    private static final String QUIET = "deadlines_quiet";
    private static final long SYNC_EVERY = 60 * 60 * 1000L;

    private Notifier() {}

    static void syncAsync(Context ctx) {
        final Context app = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                sync(app);
            } catch (Exception ignored) {
            }
        }).start();
    }

    static synchronized void sync(Context ctx) throws Exception {
        scheduleNextSync(ctx);
        JSONObject plan = new JSONObject(get(CalendarWidget.server(ctx) + "/api/notify-plan"));
        boolean pt = "pt".equals(plan.optString("lang"));
        JSONArray items = plan.optJSONArray("items");
        SharedPreferences sp = CalendarWidget.prefs(ctx);
        Set<String> oldScheduled = sp.getStringSet("scheduled", new HashSet<>());
        Set<String> oldAlarms = sp.getStringSet("alarms", new HashSet<>());
        Set<String> alarms = new HashSet<>();
        Set<String> oldShown = sp.getStringSet("shown", new HashSet<>());
        Set<String> scheduled = new HashSet<>();
        Set<String> openIds = new HashSet<>();
        AlarmManager am = ctx.getSystemService(AlarmManager.class);

        // Cancel what was scheduled before (titles or times may have changed).
        for (String key : oldScheduled) am.cancel(alarmIntent(ctx, key, "", ""));
        for (String key : oldAlarms) am.cancel(ringIntent(ctx, key, "", "", ""));

        long now = System.currentTimeMillis();
        SimpleDateFormat parse = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.ROOT);
        if (items != null) {
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                String id = it.optString("id");
                openIds.add(id);
                // Absolute times from the PC (epoch ms), so a different time zone on the phone doesn't shift them.
                Date at = it.has("atMs") ? new Date(it.getLong("atMs")) : parse.parse(it.optString("at"));
                if (at == null) continue;
                String body = it.optString("title");
                if (!it.optString("project").isEmpty()) body += " — " + it.optString("project");
                String due = it.optString("due") + (it.optString("dueTime").isEmpty() ? "" : " " + it.optString("dueTime"));
                String title = (pt ? "Prazo: " : "Due: ") + due;
                String key = id + "|" + title + "|" + body;
                if (at.getTime() <= now) {
                    if (!oldShown.contains(id)) post(ctx, id, title, body, false, pt);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at.getTime(), alarmIntent(ctx, key, title, body));
                    scheduled.add(key);
                }
                // Alarms: 1 h before the due time and at the due time.
                Date dueAt = !it.optBoolean("alarm") ? null
                        : it.has("dueAtMs") ? new Date(it.getLong("dueAtMs")) : parse.parse(it.optString("dueAt"));
                if (dueAt != null) {
                    String dt = it.optString("dueTime");
                    String[] whens = {"h1", "h0"};
                    long[] times = {dueAt.getTime() - 3600_000L, dueAt.getTime()};
                    for (int k = 0; k < 2; k++) {
                        if (times[k] <= now) continue;
                        String akey = id + "|" + whens[k];
                        String atitle = k == 0 ? (pt ? "Daqui a 1 hora (" + dt + ")" : "In 1 hour (" + dt + ")")
                                : (pt ? "Agora: prazo das " + dt : "Due now: " + dt);
                        setExact(ctx, am, times[k], ringIntent(ctx, akey, atitle, body, pt ? "pt" : "en"));
                        alarms.add(akey);
                    }
                }
            }
        }
        // Tasks completed or deleted elsewhere: remove their notification.
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        Set<String> shown = new HashSet<>(CalendarWidget.prefs(ctx).getStringSet("shown", new HashSet<>()));
        for (String id : new HashSet<>(shown)) {
            if (!openIds.contains(id)) {
                nm.cancel(id.hashCode());
                nm.cancel(alarmNid(id));
                shown.remove(id);
            }
        }
        sp.edit().putStringSet("scheduled", scheduled).putStringSet("alarms", alarms).putStringSet("shown", shown).apply();
    }

    private static void setExact(Context ctx, AlarmManager am, long when, PendingIntent pi) {
        if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) {
            PendingIntent show = PendingIntent.getActivity(ctx, 9, new Intent(ctx, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(when, show), pi);
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pi);
        }
    }

    private static PendingIntent ringIntent(Context ctx, String key, String title, String body, String lang) {
        String id = key.split("\\|", 2)[0];
        Intent i = new Intent(ctx, NotifyReceiver.class).setAction(ACTION_ALARM)
                .putExtra("id", id).putExtra("title", title).putExtra("body", body).putExtra("lang", lang);
        return PendingIntent.getBroadcast(ctx, key.hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** True if the PC says the task is still open (or the PC can't be reached: then ring to be safe). */
    static boolean stillOpen(Context ctx, String id) {
        try {
            JSONArray items = new JSONObject(get(CalendarWidget.server(ctx) + "/api/notify-plan")).optJSONArray("items");
            if (items == null) return false;
            for (int i = 0; i < items.length(); i++) if (id.equals(items.getJSONObject(i).optString("id"))) return true;
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    static int alarmNid(String id) {
        return (id + "|alarm").hashCode();
    }

    /** Ring the alarm for a task: loud (alarm volume), looping until stopped, full screen on the lock screen. */
    static void ring(Context ctx, String id, String title, String body, boolean pt) {
        if (id == null) return;
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(ALARMS, pt ? "Alarmes das tarefas" : "Task alarms", NotificationManager.IMPORTANCE_HIGH);
        Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (sound == null) sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        ch.setSound(sound, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 800, 400, 800, 400, 800});
        ch.setBypassDnd(true);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);

        int nid = alarmNid(id);
        Intent full = new Intent(ctx, AlarmActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION)
                .putExtra("id", id).putExtra("title", title).putExtra("body", body).putExtra("pt", pt);
        PendingIntent fullPi = PendingIntent.getActivity(ctx, nid, full, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stopPi = PendingIntent.getBroadcast(ctx, nid + 1,
                new Intent(ctx, NotifyReceiver.class).setAction(ACTION_ALARM_STOP).putExtra("id", id), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent donePi = PendingIntent.getBroadcast(ctx, nid + 2,
                new Intent(ctx, NotifyReceiver.class).setAction(ACTION_DONE).putExtra("id", id), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Notification n = new Notification.Builder(ctx, ALARMS)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_ALARM)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setFullScreenIntent(fullPi, true)
                .setContentIntent(fullPi)
                .setDeleteIntent(stopPi)
                .addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat), pt ? "Parar" : "Stop", stopPi).build())
                .addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat), pt ? "Tarefa concluída" : "Task completed", donePi).build())
                .setOngoing(true)
                .setTimeoutAfter(10 * 60_000L)
                .build();
        n.flags |= Notification.FLAG_INSISTENT;
        nm.notify(nid, n);
    }

    static void stopRing(Context ctx, String id) {
        if (id != null) ctx.getSystemService(NotificationManager.class).cancel(alarmNid(id));
    }

    private static PendingIntent alarmIntent(Context ctx, String key, String title, String body) {
        String id = key.split("\\|", 2)[0];
        Intent i = new Intent(ctx, NotifyReceiver.class).setAction(ACTION_NOTIFY)
                .putExtra("id", id).putExtra("title", title).putExtra("body", body);
        return PendingIntent.getBroadcast(ctx, id.hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static void scheduleNextSync(Context ctx) {
        Intent i = new Intent(ctx, NotifyReceiver.class).setAction(ACTION_SYNC);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, 7, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        ctx.getSystemService(AlarmManager.class).set(AlarmManager.RTC, System.currentTimeMillis() + SYNC_EVERY, pi);
    }

    /** Show (or re-show) the reminder for one task. silent = no sound/vibration (used when it comes back after a swipe). */
    static void post(Context ctx, String id, String title, String body, boolean silent, boolean pt) {
        if (id == null) return;
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            return;
        SharedPreferences sp = CalendarWidget.prefs(ctx);
        Set<String> shown = new HashSet<>(sp.getStringSet("shown", new HashSet<>()));
        shown.add(id);
        sp.edit().putStringSet("shown", shown)
                .putString("n:" + id, title + "\n" + body).apply();

        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, pt ? "Prazos das tarefas" : "Task deadlines", NotificationManager.IMPORTANCE_HIGH));
        nm.createNotificationChannel(new NotificationChannel(QUIET, pt ? "Prazos (repetidos, sem som)" : "Deadlines (repeated, silent)", NotificationManager.IMPORTANCE_LOW));
        nm.deleteNotificationChannel("deadlines");
        int nid = id.hashCode();
        Intent open = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(ctx, nid, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent done = new Intent(ctx, NotifyReceiver.class).setAction(ACTION_DONE).putExtra("id", id);
        PendingIntent donePi = PendingIntent.getBroadcast(ctx, nid, done, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent gone = new Intent(ctx, NotifyReceiver.class).setAction(ACTION_DISMISSED).putExtra("id", id);
        PendingIntent gonePi = PendingIntent.getBroadcast(ctx, nid + 1, gone, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Notification n = new Notification.Builder(ctx, silent ? QUIET : CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(openPi)
                .setDeleteIntent(gonePi)
                .addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat), pt ? "Tarefa concluída" : "Task completed", donePi).build())
                .setAutoCancel(false)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_REMINDER)
                .build();
        n.flags |= Notification.FLAG_NO_CLEAR;
        nm.notify(nid, n);
    }

    /** Swiped away: show it again quietly, unless the task was completed. */
    static void dismissed(Context ctx, String id) {
        SharedPreferences sp = CalendarWidget.prefs(ctx);
        String saved = sp.getString("n:" + id, null);
        if (saved == null || !sp.getStringSet("shown", new HashSet<>()).contains(id)) return;
        String[] parts = saved.split("\n", 2);
        boolean pt = "pt".equals(Locale.getDefault().getLanguage());
        post(ctx, id, parts[0], parts.length > 1 ? parts[1] : "", true, pt);
    }

    /** "Task completed": mark it done on the PC, then remove the notification. Returns false if the PC was unreachable. */
    static boolean complete(Context ctx, String id) {
        try {
            HttpURLConnection con = (HttpURLConnection) new URL(CalendarWidget.server(ctx) + "/api/tasks/" + id + "/done").openConnection();
            try {
                con.setRequestMethod("POST");
                con.setConnectTimeout(8000);
                con.setReadTimeout(8000);
                int code = con.getResponseCode();
                if (code != 200 && code != 404) return false;
            } finally {
                con.disconnect();
            }
        } catch (Exception e) {
            return false;
        }
        forget(ctx, id);
        return true;
    }

    static void forget(Context ctx, String id) {
        ctx.getSystemService(NotificationManager.class).cancel(id.hashCode());
        stopRing(ctx, id);
        // Its alarms won't ring anymore.
        AlarmManager am = ctx.getSystemService(AlarmManager.class);
        am.cancel(ringIntent(ctx, id + "|h1", "", "", ""));
        am.cancel(ringIntent(ctx, id + "|h0", "", "", ""));
        SharedPreferences sp = CalendarWidget.prefs(ctx);
        Set<String> shown = new HashSet<>(sp.getStringSet("shown", new HashSet<>()));
        shown.remove(id);
        sp.edit().putStringSet("shown", shown).remove("n:" + id).apply();
    }

    static String get(String url) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        try {
            con.setConnectTimeout(8000);
            con.setReadTimeout(8000);
            if (con.getResponseCode() != 200) throw new Exception("HTTP " + con.getResponseCode());
            InputStream in = con.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } finally {
            con.disconnect();
        }
    }
}
