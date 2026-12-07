package app.allnoted;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import java.util.Locale;

/** Deadline reminders, task alarms, "Task completed", swipe-away, periodic re-sync, and re-scheduling after a reboot or app update. */
public class NotifyReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String action = intent.getAction();
        final Context app = ctx.getApplicationContext();
        final String id = intent.getStringExtra("id");
        boolean pt = "pt".equals(Locale.getDefault().getLanguage());
        if (Notifier.ACTION_NOTIFY.equals(action)) {
            Notifier.post(app, id, intent.getStringExtra("title"), intent.getStringExtra("body"), false, pt);
            return;
        }
        if (Notifier.ACTION_DISMISSED.equals(action)) {
            Notifier.dismissed(app, id);
            return;
        }
        if (Notifier.ACTION_ALARM_STOP.equals(action)) {
            Notifier.stopRing(app, id);
            return;
        }
        final PendingResult pending = goAsync();
        if (Notifier.ACTION_ALARM.equals(action)) {
            // Ring only if the task is still open (checked with the PC; if unreachable, ring anyway).
            final String title = intent.getStringExtra("title"), body = intent.getStringExtra("body");
            final boolean apt = "pt".equals(intent.getStringExtra("lang"));
            new Thread(() -> {
                try {
                    if (id != null && Notifier.stillOpen(app, id)) Notifier.ring(app, id, title, body, apt);
                } finally {
                    pending.finish();
                }
            }).start();
            return;
        }
        if (Notifier.ACTION_DONE.equals(action)) {
            Notifier.stopRing(app, id);
            new Thread(() -> {
                try {
                    boolean ok = Notifier.complete(app, id);
                    if (!ok) new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(app,
                            pt ? "Sem ligação ao PC. Tenta outra vez." : "Can't reach the PC. Try again.", Toast.LENGTH_LONG).show());
                } finally {
                    CalendarWidget.refreshAsync(app, pending);
                }
            }).start();
            return;
        }
        // SYNC, BOOT_COMPLETED, MY_PACKAGE_REPLACED: refresh the plan and the widget.
        new Thread(() -> {
            try {
                MicService.resumeUploads(app);
                Notifier.sync(app);
            } catch (Exception ignored) {
                Notifier.scheduleNextSync(app);
            } finally {
                CalendarWidget.refreshAsync(app, pending);
            }
        }).start();
    }
}
