package app.allnoted;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** Full-screen task alarm (shown over the lock screen). The sound comes from the alarm notification. */
public class AlarmActivity extends Activity {
    private String id;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        show(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        show(intent);
    }

    private void show(Intent in) {
        id = in.getStringExtra("id");
        boolean pt = in.getBooleanExtra("pt", true);
        float dp = getResources().getDisplayMetrics().density;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#111214"));
        int pad = (int) (28 * dp);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText(in.getStringExtra("title"));
        title.setTextColor(Color.parseColor("#ececee"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView body = new TextView(this);
        body.setText(in.getStringExtra("body"));
        body.setTextColor(Color.parseColor("#a0a0a8"));
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        body.setGravity(Gravity.CENTER);
        body.setPadding(0, (int) (14 * dp), 0, (int) (48 * dp));
        root.addView(body);

        Button done = button(pt ? "Tarefa concluída" : "Task completed", "#5e6ad2", dp);
        done.setOnClickListener(v -> {
            Notifier.stopRing(this, id);
            final String tid = id;
            new Thread(() -> {
                boolean ok = Notifier.complete(getApplicationContext(), tid);
                CalendarWidget.refreshAsync(getApplicationContext(), null);
                if (!ok) new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(getApplicationContext(),
                        pt ? "Sem ligação ao PC. Tenta outra vez na notificação." : "Can't reach the PC. Try again from the notification.", Toast.LENGTH_LONG).show());
            }).start();
            finish();
        });
        root.addView(done);

        Button stop = button(pt ? "Parar alarme" : "Stop alarm", "#2a2b30", dp);
        stop.setOnClickListener(v -> {
            Notifier.stopRing(this, id);
            finish();
        });
        LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) stop.getLayoutParams();
        lp.topMargin = (int) (14 * dp);
        root.addView(stop);

        setContentView(root);
    }

    private Button button(String text, String color, float dp) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor(color));
        bg.setCornerRadius(16 * dp);
        btn.setBackground(bg);
        btn.setLayoutParams(new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (int) (64 * dp)));
        return btn;
    }

    @Override
    public void onBackPressed() {
        Notifier.stopRing(this, id);
        super.onBackPressed();
    }
}
