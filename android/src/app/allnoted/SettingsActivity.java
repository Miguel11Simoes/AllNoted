package app.allnoted;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.Locale;

/** Small settings screen: server address, test connection, add the widget, open AllNoted. */
public class SettingsActivity extends Activity {
    private static final int BG = Color.parseColor("#111214");
    private static final int SURFACE = Color.parseColor("#18191c");
    private static final int BORDER = Color.parseColor("#2a2b30");
    private static final int TEXT = Color.parseColor("#ececee");
    private static final int MUTED = Color.parseColor("#7f818b");
    private static final int ACCENT = Color.parseColor("#ececee");

    private final boolean pt = "pt".equals(Locale.getDefault().getLanguage());
    private TextView status;
    private EditText url;

    private String tr(String en, String ptText) {
        return pt ? ptText : en;
    }

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.setFillViewport(true);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(22), dp(22), dp(22), dp(22));
        scroll.addView(col);

        // Edge-to-edge: keep content clear of the status and navigation bars.
        scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            int top, bottom;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars());
                top = i.top;
                bottom = i.bottom;
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
            }
            col.setPadding(dp(22), dp(22) + top, dp(22), dp(22) + bottom);
            return insets;
        });

        // Header: logo + name.
        LinearLayout head = new LinearLayout(this);
        head.setGravity(Gravity.CENTER_VERTICAL);
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.logo);
        head.addView(logo, new LinearLayout.LayoutParams(dp(40), dp(40)));
        TextView name = text("AllNoted Widget", 20, TEXT, true);
        name.setPadding(dp(12), 0, 0, 0);
        head.addView(name);
        col.addView(head);

        col.addView(gap(18));
        col.addView(text(tr(
                "Shows your AllNoted month on the home screen. Tap it to open AllNoted. It updates every 30 minutes and when you add it.",
                "Mostra o teu mês do AllNoted no ecrã principal. Toca nele para abrir o AllNoted. Atualiza a cada 30 minutos e quando o adicionas."),
                14, MUTED, false));

        col.addView(gap(22));
        col.addView(text(tr("AllNoted address (PC)", "Endereço do AllNoted (PC)"), 13, TEXT, true));
        col.addView(gap(8));
        url = new EditText(this);
        url.setText(CalendarWidget.server(this));
        url.setTextColor(TEXT);
        url.setHintTextColor(MUTED);
        url.setHint("https://pc.tailnet.ts.net");
        url.setTextSize(15);
        url.setSingleLine(true);
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setPadding(dp(12), dp(10), dp(12), dp(10));
        url.setBackground(box(SURFACE, BORDER));
        col.addView(url, new LinearLayout.LayoutParams(-1, -2));
        col.addView(gap(6));
        col.addView(text(tr("The same address you open AllNoted with on this phone (Tailscale).",
                "O mesmo endereço com que abres o AllNoted neste telemóvel (Tailscale)."), 12, MUTED, false));

        col.addView(gap(18));
        col.addView(button(tr("Save and update", "Guardar e atualizar"), true, v -> saveAndTest()));
        col.addView(gap(10));
        col.addView(button(tr("Add widget to home screen", "Adicionar widget ao ecrã principal"), false, v -> pinWidget()));
        col.addView(gap(10));
        col.addView(button(tr("Open AllNoted", "Abrir AllNoted"), false, v -> {
            try {
                startActivity(CalendarWidget.openAppIntent(this));
            } catch (Exception e) {
                status.setText(e.getMessage());
            }
        }));

        col.addView(gap(16));
        status = text("", 13, MUTED, false);
        col.addView(status);

        setContentView(scroll);
    }

    private void saveAndTest() {
        String s = url.getText().toString().trim();
        if (!s.isEmpty() && !s.startsWith("http")) s = "https://" + s;
        CalendarWidget.prefs(this).edit().putString("server", s).apply();
        url.setText(CalendarWidget.server(this));
        status.setTextColor(MUTED);
        status.setText(tr("Connecting…", "A ligar…"));
        new Thread(() -> {
            String msg;
            boolean ok;
            try {
                int days = CalendarWidget.fetch(getApplicationContext());
                ok = true;
                msg = tr("Connected. " + days + " days with content.", "Ligado. " + days + " dias com conteúdo.");
            } catch (Exception e) {
                ok = false;
                msg = tr("Could not connect: ", "Não foi possível ligar: ") + e.getMessage()
                        + tr("\nIs the PC on, with AllNoted running and Tailscale connected?",
                        "\nO PC está ligado, com o AllNoted a correr e o Tailscale ligado?");
            }
            CalendarWidget.renderAll(getApplicationContext());
            final String m = msg;
            final boolean good = ok;
            runOnUiThread(() -> {
                status.setTextColor(good ? Color.parseColor("#3fb67f") : Color.parseColor("#e5675f"));
                status.setText(m);
            });
        }).start();
    }

    private void pinWidget() {
        AppWidgetManager mgr = getSystemService(AppWidgetManager.class);
        if (mgr != null && mgr.isRequestPinAppWidgetSupported()) {
            mgr.requestPinAppWidget(new ComponentName(this, CalendarWidget.class), null, null);
        } else {
            status.setTextColor(MUTED);
            status.setText(tr("Long-press the home screen, choose Widgets and find AllNoted.",
                    "Carrega sem largar no ecrã principal, escolhe Widgets e procura AllNoted."));
        }
    }

    // ---------- small view helpers ----------

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.15f);
        if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return t;
    }

    private View gap(int h) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(1, dp(h)));
        return v;
    }

    private GradientDrawable box(int fill, int stroke) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(9));
        g.setStroke(dp(1), stroke);
        return g;
    }

    private Button button(String label, boolean primary, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(15);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setTextColor(primary ? BG : TEXT);
        b.setBackground(primary ? box(ACCENT, ACCENT) : box(SURFACE, BORDER));
        b.setStateListAnimator(null);
        b.setMinHeight(dp(46));
        b.setOnClickListener(onClick);
        b.setLayoutParams(new LinearLayout.LayoutParams(-1, dp(48)));
        return b;
    }
}
