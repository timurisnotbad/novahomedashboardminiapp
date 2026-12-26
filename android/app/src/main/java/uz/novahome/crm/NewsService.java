package uz.novahome.crm;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Notifications without Google services and without a browser: one quiet connection to the CRM that is answered when a
 * guest is waiting. Android keeps such a service alive only with a permanent (silent) line in the notification shade.
 */
public class NewsService extends Service {
    static final String LINK = "link", NEWS = "news";
    private static final int WAIT_S = 100, LOGIN_ID = 2;
    static volatile boolean running;

    private final Object bell = new Object();
    private volatile HttpURLConnection line;
    private volatile long heard = SystemClock.elapsedRealtime();
    private Thread worker;
    private ConnectivityManager.NetworkCallback net;

    static void start(Context c) {
        try {
            c.startForegroundService(new Intent(c, NewsService.class));
        } catch (RuntimeException e) { /* Android refuses it from the background: it starts when the app is opened */ }
    }

    static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel link = new NotificationChannel(LINK, c.getString(R.string.ch_link), NotificationManager.IMPORTANCE_MIN);
        link.setShowBadge(false);
        NotificationChannel news = new NotificationChannel(NEWS, c.getString(R.string.ch_news), NotificationManager.IMPORTANCE_HIGH);
        news.enableVibration(true);
        news.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        nm.createNotificationChannel(link);
        nm.createNotificationChannel(news);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        channels(this);
        Notification n = new Notification.Builder(this, LINK).setSmallIcon(R.drawable.ic_note).setContentTitle(getString(R.string.link_on))
                .setContentIntent(open(Crm.HOME)).setGroup(LINK).setOngoing(true).setShowWhen(false).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, n);
        CookieManager.getInstance();
        running = true;
        net = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) { ring(); }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(net);
        worker = new Thread(this::listen, "news");
        worker.start();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        // a look every quarter of an hour: a connection can die in a sleeping phone without a word
        PendingIntent p = PendingIntent.getBroadcast(this, 0, new Intent(this, WakeReceiver.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        getSystemService(AlarmManager.class).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 15 * 60_000L, p);
        if (SystemClock.elapsedRealtime() - heard > (WAIT_S + 60) * 1000L) hangUp();
        ring();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        worker.interrupt();
        hangUp();
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(net);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) { return null; }

    private void ring() { synchronized (bell) { bell.notifyAll(); } }

    private void hangUp() {
        HttpURLConnection c = line;
        if (c != null) new Thread(c::disconnect).start();
    }

    private void pause(long ms) throws InterruptedException { synchronized (bell) { bell.wait(ms); } }

    private void listen() {
        SharedPreferences memory = Crm.memory(this);
        PowerManager.WakeLock awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nova:news");
        awake.setReferenceCounted(false);
        long rest = 5_000;
        try {
            while (running) {
                String cookie = Crm.cookie();
                if (cookie == null) { stopSelf(); return; }
                long after = memory.getLong("after", -1);
                int code = 0;
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(Crm.BASE + "/api/crm/app/news?wait=" + WAIT_S + "&after=" + after + "&device=" + Crm.device(this)).openConnection();
                    line = c;
                    c.setInstanceFollowRedirects(false);
                    c.setUseCaches(false);
                    c.setConnectTimeout(20_000);
                    c.setReadTimeout((WAIT_S + 15) * 1000);
                    c.setRequestProperty("Cookie", cookie);
                    code = c.getResponseCode();
                    awake.acquire(3_000);  // long enough to show the news and to ask again
                    if (code == 200) {
                        JSONObject d = new JSONObject(read(c.getInputStream()));
                        JSONArray items = d.getJSONArray("items");
                        for (int i = 0; i < items.length() && running; i++) show(items.getJSONObject(i));
                        memory.edit().putLong("after", d.getLong("last")).apply();
                        getSystemService(NotificationManager.class).cancel(LOGIN_ID);
                        heard = SystemClock.elapsedRealtime();
                        rest = 5_000;
                    }
                } catch (Exception e) { /* no connection: a pause below, or until the network is back */ }
                finally { if (line != null) line.disconnect(); line = null; }
                if (code == 200) { if (after < 0) continue; pause(500); continue; }
                if (code == 401) {
                    if (cookie.equals(Crm.cookie())) signIn();
                    stopSelf();
                    return;
                }
                pause(code == 404 ? 600_000 : rest);
                rest = Math.min(rest * 2, 60_000);
            }
        } catch (InterruptedException e) { /* the service is over */ }
    }

    private static String read(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
        in.close();
        return out.toString("UTF-8");
    }

    private PendingIntent open(String url) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url), this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void show(JSONObject n) {
        if (MainActivity.visible) return;  // the open CRM shows it itself
        String body = n.optString("body"), tag = n.optString("tag", "nh");
        Notification hidden = new Notification.Builder(this, NEWS).setSmallIcon(R.drawable.ic_note).setContentTitle(getString(R.string.app_name)).setContentText(getString(R.string.news_hidden)).build();
        getSystemService(NotificationManager.class).notify(tag, 3, new Notification.Builder(this, NEWS).setSmallIcon(R.drawable.ic_note).setColor(getColor(R.color.accent))
                .setContentTitle(n.optString("title", getString(R.string.app_name))).setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(open(Crm.page(n.optString("url")))).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(hidden).build());
    }

    private void signIn() {
        getSystemService(NotificationManager.class).notify(LOGIN_ID, new Notification.Builder(this, NEWS).setSmallIcon(R.drawable.ic_note)
                .setContentTitle(getString(R.string.login_title)).setContentText(getString(R.string.login_text)).setContentIntent(open(Crm.HOME)).setAutoCancel(true).build());
    }
}
