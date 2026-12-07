package app.allnoted;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.Locale;

/** AllNoted as an Android app: the AllNoted interface (served by the PC) in a full-screen WebView. */
public class MainActivity extends Activity {
    private static final int REQ_MIC = 1, REQ_FILE = 2, REQ_NOTIFY = 3;
    private static final int BG = Color.parseColor("#111214");

    private FrameLayout root;
    private WebView web;
    private View errorView;
    private TextView errorDetail;
    private boolean mainFrameError;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingMic;
    private final boolean pt = "pt".equals(Locale.getDefault().getLanguage());

    private String tr(String en, String p) {
        return pt ? p : en;
    }

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(BG);

        web = new WebView(this);
        web.setBackgroundColor(BG);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " AllNotedApp/1.0");
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.addJavascriptInterface(new Bridge(), "AllNotedNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (isOwn(u)) return false;
                openExternal(u);
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                mainFrameError = false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    mainFrameError = true;
                    showError(String.valueOf(err.getDescription()));
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!mainFrameError) hideError();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                boolean wantsMic = false;
                for (String r : request.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsMic = true;
                if (!wantsMic) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    pendingMic = request;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent i = params.createIntent();
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(i, REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        web.setDownloadListener((url, ua, cd, mime, len) -> openExternal(Uri.parse(url)));

        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        buildErrorView();
        setContentView(root);
        applyInsets();

        if (state != null) web.restoreState(state);
        else web.loadUrl(CalendarWidget.server(this) + "/");

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
        }
        Notifier.syncAsync(this);
        MicService.resumeUploads(this); // recordings whose upload to the PC did not finish
    }

    private boolean isOwn(Uri u) {
        Uri server = Uri.parse(CalendarWidget.server(this));
        return u.getHost() != null && u.getHost().equalsIgnoreCase(server.getHost());
    }

    private void openExternal(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception ignored) {
        }
    }

    private void goBack() {
        if (errorView.getVisibility() == View.VISIBLE) {
            moveTaskToBack(true);
        } else if (web.canGoBack()) {
            web.goBack();
        } else {
            moveTaskToBack(true); // keep the app (and any recording) alive
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        web.resumeTimers();
        if (mainFrameError) web.reload();
    }

    @Override
    protected void onPause() {
        super.onPause();
        // While recording, keep the page running in the background (screen locked).
        if (!MicService.running) web.onPause();
        CalendarWidget.refreshAsync(this, null);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        if (isFinishing() && !MicService.running) web.destroy();
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE && fileCallback != null) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    result = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) result[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(result);
            fileCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQ_MIC && pendingMic != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
                pendingMic.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else pendingMic.deny();
            pendingMic = null;
        }
        if (requestCode == REQ_NOTIFY) Notifier.syncAsync(this);
    }

    // ---------- layout ----------

    private void applyInsets() {
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int top, bottom, left, right;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                top = bars.top;
                left = bars.left;
                right = bars.right;
                bottom = Math.max(bars.bottom, ime.bottom);
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
                left = insets.getSystemWindowInsetLeft();
                right = insets.getSystemWindowInsetRight();
            }
            v.setPadding(left, top, right, bottom);
            return WindowInsets.CONSUMED;
        });
    }

    private void buildErrorView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(32), dp(32), dp(32), dp(32));
        box.setBackgroundColor(BG);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.logo);
        box.addView(logo, new LinearLayout.LayoutParams(dp(64), dp(64)));
        box.addView(space(20));

        TextView title = new TextView(this);
        title.setText(tr("Can't reach AllNoted on the PC", "Não foi possível ligar ao AllNoted no PC"));
        title.setTextColor(Color.parseColor("#ececee"));
        title.setTextSize(18);
        title.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        title.setGravity(Gravity.CENTER);
        box.addView(title);
        box.addView(space(8));

        TextView hint = new TextView(this);
        hint.setText(tr("Check that the PC is on with AllNoted running, and that Tailscale is connected on this phone.",
                "Confirma que o PC está ligado com o AllNoted a correr e que o Tailscale está ligado neste telemóvel."));
        hint.setTextColor(Color.parseColor("#9a9ca5"));
        hint.setTextSize(14);
        hint.setGravity(Gravity.CENTER);
        hint.setLineSpacing(0, 1.2f);
        box.addView(hint);
        box.addView(space(6));

        errorDetail = new TextView(this);
        errorDetail.setTextColor(Color.parseColor("#6b6d76"));
        errorDetail.setTextSize(12);
        errorDetail.setGravity(Gravity.CENTER);
        box.addView(errorDetail);
        box.addView(space(24));

        box.addView(button(tr("Try again", "Tentar outra vez"), true, v -> {
            hideError();
            web.loadUrl(CalendarWidget.server(this) + "/");
        }));
        box.addView(space(10));
        box.addView(button(tr("Server address", "Endereço do servidor"), false,
                v -> startActivity(new Intent(this, SettingsActivity.class))));

        errorView = box;
        errorView.setVisibility(View.GONE);
        root.addView(errorView, new FrameLayout.LayoutParams(-1, -1));
    }

    private void showError(String detail) {
        errorDetail.setText(detail);
        errorView.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        errorView.setVisibility(View.GONE);
    }

    private View space(int h) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(1, dp(h)));
        return v;
    }

    private Button button(String label, boolean primary, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(15);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setTextColor(primary ? BG : Color.parseColor("#ececee"));
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(9));
        g.setColor(primary ? Color.parseColor("#ececee") : Color.parseColor("#18191c"));
        g.setStroke(dp(1), primary ? Color.parseColor("#ececee") : Color.parseColor("#2a2b30"));
        b.setBackground(g);
        b.setStateListAnimator(null);
        b.setOnClickListener(onClick);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(260), dp(48)));
        return b;
    }

    // ---------- JavaScript bridge (window.AllNotedNative) ----------

    private class Bridge {
        /** Native microphone recording (keeps recording with the screen locked). false = not possible: use the web recorder. */
        @JavascriptInterface
        public boolean recStart(String id) {
            if (!MicService.hasMicPermission(MainActivity.this)) {
                runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC));
                return false;
            }
            Intent i = new Intent(MainActivity.this, MicService.class).setAction(MicService.ACTION_NATIVE_START).putExtra("id", id);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
            for (int k = 0; k < 40 && MicService.recorder == null; k++) {
                try {
                    Thread.sleep(50);
                } catch (InterruptedException e) {
                    break;
                }
            }
            return MicService.recorder != null;
        }

        @JavascriptInterface
        public void recStop() {
            startService(new Intent(MainActivity.this, MicService.class).setAction(MicService.ACTION_NATIVE_STOP));
        }

        @JavascriptInterface
        public boolean recPause() {
            return MicService.pause();
        }

        @JavascriptInterface
        public boolean recResume() {
            return MicService.resume();
        }

        @JavascriptInterface
        public float recLevel() {
            return MicService.level();
        }

        @JavascriptInterface
        public boolean recActive() {
            return MicService.recorder != null;
        }

        @JavascriptInterface
        public void recording(boolean active) {
            runOnUiThread(() -> {
                Intent i = new Intent(MainActivity.this, MicService.class);
                if (active) {
                    if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
                    else startService(i);
                } else {
                    stopService(i);
                }
            });
        }

        @JavascriptInterface
        public void keepScreenOn(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void refreshWidget() {
            CalendarWidget.refreshAsync(getApplicationContext(), null);
            Notifier.syncAsync(getApplicationContext());
        }

        @JavascriptInterface
        public void setTheme(String bg, boolean light) {
            runOnUiThread(() -> {
                int c;
                try {
                    c = Color.parseColor(bg);
                } catch (Exception e) {
                    c = BG;
                }
                root.setBackgroundColor(c);
                web.setBackgroundColor(c);
                getWindow().setStatusBarColor(c);
                getWindow().setNavigationBarColor(c);
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController ctl = getWindow().getInsetsController();
                    if (ctl != null) {
                        int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                        ctl.setSystemBarsAppearance(light ? mask : 0, mask);
                    }
                }
            });
        }
    }
}
