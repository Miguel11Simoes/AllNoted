package app.allnoted;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Foreground service for meeting recordings.
 * Native mode (Android app): the microphone is recorded here with Android's MediaRecorder, so the recording keeps
 * going with the screen locked or in another app (the WebView's microphone is cut off in the background).
 * The file (AAC, survives a crash) is uploaded to the PC when the recording stops, with retries until it arrives.
 * Web mode (old): only keeps the process and the CPU awake while the page records.
 */
public class MicService extends Service {
    static volatile boolean running;
    static volatile MediaRecorder recorder;
    static volatile String recId;
    static volatile boolean paused;
    private PowerManager.WakeLock wakeLock;

    static final String ACTION_NATIVE_START = "app.allnoted.REC_START";
    static final String ACTION_NATIVE_STOP = "app.allnoted.REC_STOP";

    static File recDir(Context ctx) {
        File d = new File(ctx.getFilesDir(), "rec");
        d.mkdirs();
        return d;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_NATIVE_STOP.equals(action)) {
            stopNative(this);
            stopSelf();
            return START_NOT_STICKY;
        }

        boolean pt = "pt".equals(Locale.getDefault().getLanguage());
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("recording", pt ? "Gravação" : "Recording", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 10, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(this, "recording")
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(pt ? "A gravar reunião" : "Recording meeting")
                .setContentText(pt ? "Toca para abrir o AllNoted" : "Tap to open AllNoted")
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, pt ? "Parar e enviar" : "Stop and send",
                        PendingIntent.getService(this, 11, new Intent(this, MicService.class).setAction(ACTION_NATIVE_STOP),
                                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)).build())
                .setOngoing(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        else startForeground(1, n);

        if (wakeLock == null) {
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "allnoted:recording");
            wakeLock.acquire(8 * 60 * 60 * 1000L);
        }
        running = true;

        if (ACTION_NATIVE_START.equals(action) && recorder == null) {
            try {
                startNative(this, intent.getStringExtra("id"));
            } catch (Exception e) {
                recorder = null;
                recId = null;
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    private static void startNative(Context ctx, String id) throws Exception {
        File out = new File(recDir(ctx), id + ".aac");
        MediaRecorder mr = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(ctx) : new MediaRecorder();
        mr.setAudioSource(MediaRecorder.AudioSource.MIC);
        mr.setOutputFormat(MediaRecorder.OutputFormat.AAC_ADTS); // stream format: readable even if the app dies
        mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
        mr.setAudioChannels(1);
        mr.setAudioSamplingRate(44100);
        mr.setAudioEncodingBitRate(64000);
        mr.setOutputFile(out.getAbsolutePath());
        mr.prepare();
        mr.start();
        recorder = mr;
        recId = id;
        paused = false;
        // Remember it, so an interrupted upload is retried later.
        addPending(ctx, id);
    }

    /** Stops the native recorder (if any) and uploads the file in the background. */
    static void stopNative(Context ctx) {
        MediaRecorder mr = recorder;
        String id = recId;
        recorder = null;
        recId = null;
        paused = false;
        if (mr != null) {
            try {
                mr.stop();
            } catch (Exception ignored) {
                /* nothing recorded yet */
            }
            mr.release();
        }
        if (id != null) uploadAsync(ctx.getApplicationContext(), id);
    }

    static boolean pause() {
        MediaRecorder mr = recorder;
        if (mr == null || paused) return false;
        mr.pause();
        paused = true;
        return true;
    }

    static boolean resume() {
        MediaRecorder mr = recorder;
        if (mr == null || !paused) return false;
        mr.resume();
        paused = false;
        return true;
    }

    /** 0..1 microphone level for the meter in the app. */
    static float level() {
        MediaRecorder mr = recorder;
        if (mr == null || paused) return 0;
        try {
            return Math.min(1f, mr.getMaxAmplitude() / 12000f);
        } catch (Exception e) {
            return 0;
        }
    }

    static boolean hasMicPermission(Context ctx) {
        return ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    // ---------- upload (retried until the PC has it) ----------

    private static synchronized void addPending(Context ctx, String id) {
        SharedPreferences sp = CalendarWidget.prefs(ctx);
        Set<String> s = new HashSet<>(sp.getStringSet("pendingRec", new HashSet<>()));
        s.add(id);
        sp.edit().putStringSet("pendingRec", s).apply();
    }

    private static synchronized void removePending(Context ctx, String id) {
        SharedPreferences sp = CalendarWidget.prefs(ctx);
        Set<String> s = new HashSet<>(sp.getStringSet("pendingRec", new HashSet<>()));
        s.remove(id);
        sp.edit().putStringSet("pendingRec", s).apply();
    }

    private static final Set<String> uploading = new HashSet<>();

    static void uploadAsync(Context ctx, String id) {
        synchronized (uploading) {
            if (!uploading.add(id)) return;
        }
        new Thread(() -> {
            try {
                for (int attempt = 0; attempt < 40; attempt++) {
                    if (upload(ctx, id)) return;
                    try {
                        Thread.sleep(Math.min(5 * 60_000L, 5_000L * (attempt + 1)));
                    } catch (InterruptedException e) {
                        return;
                    }
                }
            } finally {
                synchronized (uploading) {
                    uploading.remove(id);
                }
            }
        }).start();
    }

    /** Retry uploads that did not finish (called when the app opens and on the hourly sync). */
    static void resumeUploads(Context ctx) {
        Set<String> s = CalendarWidget.prefs(ctx).getStringSet("pendingRec", new HashSet<>());
        for (String id : s) if (!id.equals(recId)) uploadAsync(ctx.getApplicationContext(), id);
    }

    private static boolean upload(Context ctx, String id) {
        File f = new File(recDir(ctx), id + ".aac");
        String server = CalendarWidget.server(ctx);
        try {
            if (f.exists() && f.length() > 0) {
                HttpURLConnection con = (HttpURLConnection) new URL(server + "/api/rec/" + id + "/file").openConnection();
                try {
                    con.setRequestMethod("POST");
                    con.setDoOutput(true);
                    con.setFixedLengthStreamingMode(f.length());
                    con.setRequestProperty("Content-Type", "audio/aac");
                    con.setConnectTimeout(15000);
                    con.setReadTimeout(120000);
                    try (InputStream in = new FileInputStream(f); OutputStream out = con.getOutputStream()) {
                        byte[] buf = new byte[64 * 1024];
                        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                    }
                    if (con.getResponseCode() != 200) return false;
                } finally {
                    con.disconnect();
                }
            }
            HttpURLConnection fin = (HttpURLConnection) new URL(server + "/api/rec/" + id + "/finish").openConnection();
            try {
                fin.setRequestMethod("POST");
                fin.setDoOutput(true);
                fin.setRequestProperty("Content-Type", "application/json");
                fin.setConnectTimeout(15000);
                fin.setReadTimeout(10 * 60_000); // the PC converts the file before answering
                try (OutputStream out = fin.getOutputStream()) {
                    out.write("{\"mime\":\"audio/aac\"}".getBytes("UTF-8"));
                }
                int code = fin.getResponseCode();
                if (code != 200 && code != 404) return false;
            } finally {
                fin.disconnect();
            }
            f.delete();
            removePending(ctx, id);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public void onDestroy() {
        if (recorder != null) stopNative(this); // service killed while recording: keep what was recorded
        running = false;
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
