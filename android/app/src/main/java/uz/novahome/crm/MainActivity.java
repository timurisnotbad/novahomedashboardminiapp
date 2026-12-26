package uz.novahome.crm;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.MimeTypeMap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Set;

/** The CRM in a window of its own: Android's built-in WebView, no browser needed. */
public class MainActivity extends Activity {
    private static final int PICK = 1, ASK_NOTIFY = 2;
    private static final int MIN_ENGINE = 108;
    static volatile boolean visible;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView web;
    private View cover, fullView;
    private boolean failed, shown, dead;
    private static long crashed;
    private ValueCallback<Uri[]> picking;
    private File photo;
    private ConnectivityManager.NetworkCallback net;

    // ---- the window -----------------------------------------------------------------------------
    @Override
    protected void onCreate(Bundle old) {
        super.onCreate(old);
        NewsService.channels(this);
        cleanPhotos(0);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.bar));
        cover = getLayoutInflater().inflate(R.layout.cover, root, false);
        cover.findViewById(R.id.again).setOnClickListener(v -> retry());
        root.addView(cover);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {  // the page gets exactly the free box: without the system bars and the keyboard
            getWindow().setDecorFitsSystemWindows(false);
            WindowManager.LayoutParams a = getWindow().getAttributes();
            a.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;  // no black strip around the camera
            getWindow().setAttributes(a);
            root.setOnApplyWindowInsetsListener((v, in) -> {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                if (fullView == null) v.setPadding(i.left, i.top, i.right, i.bottom); else v.setPadding(0, 0, 0, 0);
                return WindowInsets.CONSUMED;
            });
        }
        makeWeb();
        if (old == null || web.restoreState(old) == null) web.loadUrl(asked(getIntent()));
        checkEngine();

        net = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { ui.post(() -> { if (failed) retry(); }); }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(net);
    }

    private static String asked(Intent i) { return Crm.page(i == null ? null : i.getDataString()); }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        if (i.getData() != null) web.loadUrl(asked(i));  // the same page with another #section does not reload
    }

    @Override
    protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); web.saveState(b); }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        web.onResume();
        ui.post(watch);
    }

    @Override
    protected void onPause() {
        visible = false;
        ui.removeCallbacks(watch);
        CookieManager.getInstance().flush();
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(net);
        ui.removeCallbacksAndMessages(null);
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (fullView != null) web.getWebChromeClient().onHideCustomView();
        else if (!failed && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    // ---- the page -------------------------------------------------------------------------------
    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void makeWeb() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.ground));
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);  // the sound of a new message
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setGeolocationEnabled(false);
        s.setTextZoom(Math.max(100, Math.min(s.getTextZoom(), 115)));  // larger letters of the phone are kept, within what fits
        s.setUserAgentString(s.getUserAgentString() + " NovaCRM-Android/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.addJavascriptInterface(new Bridge(), "NovaApp");  // only pages of the CRM are ever opened here
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, agent, disposition, mime, size) -> download(url, disposition, mime));
    }

    /** A phone straight from the box can have a WebView of its factory years; the CRM would stay an empty page there. */
    private void checkEngine() {
        PackageInfo p = WebView.getCurrentWebViewPackage();
        int v = 0;
        try { v = Integer.parseInt(p.versionName.split("\\.")[0]); } catch (RuntimeException e) { /* unknown: let it try */ }
        if (v == 0 || v >= MIN_ENGINE) return;
        new AlertDialog.Builder(this).setTitle(R.string.old_title).setMessage(R.string.old_text).setNegativeButton(R.string.later, null)
                .setPositiveButton(R.string.update, (d, w) -> give(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + p.packageName)))).show();
    }

    private void retry() {
        if (dead) { recreate(); return; }
        failed = false;
        message(0, 0);
        String at = web.getUrl();
        if (at != null && Crm.own(Uri.parse(at))) web.reload(); else web.loadUrl(asked(getIntent()));
    }

    /** 0 = only the logo while the page is on its way. */
    private void message(int title, int text) {
        cover.setVisibility(View.VISIBLE);
        int see = title == 0 ? View.INVISIBLE : View.VISIBLE;
        for (int id : new int[]{R.id.title, R.id.text, R.id.again}) cover.findViewById(id).setVisibility(see);
        if (title == 0) return;
        ((TextView) cover.findViewById(R.id.title)).setText(title);
        ((TextView) cover.findViewById(R.id.text)).setText(text);
    }

    private void fail(int title, int text) {
        failed = true;
        message(title, text);
        ui.removeCallbacks(again);
        ui.postDelayed(again, 15_000);
    }

    private final Runnable again = () -> { if (failed && visible) retry(); };

    private void outside(Uri u) {
        String scheme = u.getScheme() == null ? "" : u.getScheme();
        if (scheme.equals("intent") || scheme.equals("file") || scheme.equals("content") || scheme.equals("javascript")) return;
        try {
            startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_DEFAULT));
        } catch (ActivityNotFoundException | SecurityException e) {
            toast(R.string.no_app);
        }
    }

    private class Pages extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!Crm.own(u)) {
                if (r.isForMainFrame() || !"https".equals(u.getScheme())) outside(u);
                return true;
            }
            String p = u.getPath() == null ? "/" : u.getPath();
            if (r.isForMainFrame() && p.startsWith("/api/")) { download(u.toString(), null, null); return true; }  // a file, not a page
            return false;
        }

        @Override
        public void onPageStarted(WebView v, String url, Bitmap icon) { failed = false; }

        @Override
        public void onPageCommitVisible(WebView v, String url) {
            if (failed) return;
            cover.setVisibility(View.GONE);
            shown = true;
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame()) fail(R.string.off_title, R.string.off_text);
        }

        @Override
        public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse a) {
            if (r.isForMainFrame() && a.getStatusCode() >= 500) fail(R.string.busy_title, R.string.busy_text);
        }

        @Override
        public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
            h.cancel();
            fail(R.string.ssl_title, R.string.ssl_text);
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {  // the phone took the page's memory back
            dead = true;
            long now = SystemClock.elapsedRealtime();
            if (crashed == 0 || now - crashed > 60_000) recreate(); else fail(R.string.old_title, R.string.old_text);  // again at once: not by chance
            crashed = now;
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onJsAlert(WebView v, String url, String text, JsResult r) {
            new AlertDialog.Builder(MainActivity.this).setMessage(text).setPositiveButton(R.string.ok, null).setOnDismissListener(d -> r.confirm()).show();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView v, String url, String text, JsResult r) {
            new AlertDialog.Builder(MainActivity.this).setMessage(text).setPositiveButton(R.string.yes, (d, w) -> r.confirm())
                    .setNegativeButton(R.string.no, (d, w) -> r.cancel()).setOnCancelListener(d -> r.cancel()).show();
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) { return pick(cb, p); }

        @Override
        public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }

        @Override
        public void onShowCustomView(View view, CustomViewCallback cb) {
            fullView = view;
            root.addView(view);
            web.setVisibility(View.INVISIBLE);
            root.requestApplyInsets();
        }

        @Override
        public void onHideCustomView() {
            if (fullView == null) return;
            root.removeView(fullView);
            fullView = null;
            web.setVisibility(View.VISIBLE);
            root.requestApplyInsets();
        }
    }

    // ---- photos and files for the CRM -------------------------------------------------------------
    private boolean pick(ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams p) {
        if (picking != null) picking.onReceiveValue(null);
        picking = cb;
        photo = null;
        Set<String> types = new LinkedHashSet<>();
        for (String part : p.getAcceptTypes()) for (String t : part.split(",")) {
            t = t.trim().toLowerCase();
            if (t.startsWith(".")) t = MimeTypeMap.getSingleton().getMimeTypeFromExtension(t.substring(1));
            if (t != null && t.contains("/")) types.add(t);
        }
        boolean images = types.isEmpty();
        for (String t : types) images |= t.startsWith("image/") || t.equals("*/*");
        Intent camera = null;
        if (images) {
            cleanPhotos(10 * 60_000L);
            File dir = new File(getCacheDir(), "camera");
            dir.mkdirs();
            photo = new File(dir, System.currentTimeMillis() + ".jpg");
            Uri to = FileProvider.getUriForFile(this, getPackageName() + ".files", photo);
            camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, to).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            camera.setClipData(android.content.ClipData.newRawUri("", to));
        }
        if (camera != null && p.isCaptureEnabled()) {
            try {
                startActivityForResult(camera, PICK);
                return true;
            } catch (ActivityNotFoundException | SecurityException e) { /* no camera app: choose a file */ }
        }
        Intent files = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.size() == 1 ? types.iterator().next() : "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        if (types.size() > 1) files.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        Intent ask = Intent.createChooser(files, getString(R.string.choose));
        if (camera != null) ask.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{camera});
        try {
            startActivityForResult(ask, PICK);
            return true;
        } catch (ActivityNotFoundException e) {
            toast(R.string.no_app);
            picking = null;
            return false;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent d) {
        super.onActivityResult(code, result, d);
        if (code != PICK || picking == null) return;
        ArrayList<Uri> got = new ArrayList<>();
        if (result == RESULT_OK) {
            if (photo != null && photo.length() > 0) got.add(FileProvider.getUriForFile(this, getPackageName() + ".files", photo));
            else if (d != null && d.getClipData() != null) for (int i = 0; i < d.getClipData().getItemCount(); i++) got.add(d.getClipData().getItemAt(i).getUri());
            else if (d != null && d.getData() != null) got.add(d.getData());
        }
        got.removeIf(u -> u == null || !"content".equals(u.getScheme()));
        picking.onReceiveValue(got.isEmpty() ? null : got.toArray(new Uri[0]));
        picking = null;
    }

    /** Photos of passports do not stay in the phone. */
    private void cleanPhotos(long olderMs) {
        File[] all = new File(getCacheDir(), "camera").listFiles();
        if (all != null) for (File f : all) if (System.currentTimeMillis() - f.lastModified() >= olderMs) f.delete();
    }

    // ---- files from the CRM -----------------------------------------------------------------------
    private void download(String url, String disposition, String mime) {
        if (url.startsWith("blob:")) {  // made by the page itself: only the page can read it
            web.evaluateJavascript("(function(u){var n='';try{[document].concat([].map.call(document.querySelectorAll('iframe'),function(f){return f.contentDocument})).forEach(function(d){"
                    + "d&&d.querySelectorAll('a[download]').forEach(function(a){if(a.href===u)n=a.download})})}catch(e){}"
                    + "fetch(u).then(function(r){return r.blob()}).then(function(b){var f=new FileReader();f.onload=function(){NovaApp.save(n,b.type,String(f.result).split(',')[1]||'')};f.readAsDataURL(b)})"
                    + ".catch(function(){NovaApp.save('','','')})})(" + org.json.JSONObject.quote(url) + ")", null);
            return;
        }
        Uri u = Uri.parse(url);
        if (!Crm.own(u)) { outside(u); return; }
        toast(R.string.loading);
        new Thread(() -> {
            String name = null, type = mime;
            try {  // the name and the type are in the answer
                java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                c.setConnectTimeout(20_000);
                c.setReadTimeout(120_000);
                c.setInstanceFollowRedirects(false);
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) c.setRequestProperty("Cookie", cookie);
                if (c.getResponseCode() != 200) throw new java.io.IOException("HTTP " + c.getResponseCode());
                type = c.getContentType() == null ? mime : c.getContentType().split(";")[0].trim();
                String cd = c.getHeaderField("Content-Disposition");
                name = URLUtil.guessFileName(url, cd == null ? disposition : cd, type);
                try (java.io.InputStream in = c.getInputStream()) { store(name, type, in); }
            } catch (Exception e) {
                ui.post(() -> toast(R.string.not_loaded));
            }
        }, "file").start();
    }

    private void store(String name, String mime, java.io.InputStream in) throws Exception {
        String clean = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
        while (clean.startsWith(".")) clean = clean.substring(1);
        if (clean.isEmpty()) clean = "nova";
        if (!clean.contains(".")) { String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime); if (ext != null) clean += "." + ext; }
        String type = mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
        Uri u;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, clean);
            v.put(MediaStore.MediaColumns.MIME_TYPE, type);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            try (OutputStream out = getContentResolver().openOutputStream(u)) { copy(in, out); }
            catch (Exception e) { getContentResolver().delete(u, null, null); throw e; }
        } else {
            File f = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), clean);
            try (OutputStream out = new FileOutputStream(f)) { copy(in, out); }
            u = FileProvider.getUriForFile(this, getPackageName() + ".files", f);
        }
        String title = clean;
        ui.post(() -> saved(title, type, u));
    }

    private static void copy(java.io.InputStream in, OutputStream out) throws java.io.IOException {
        byte[] b = new byte[65536];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    }

    private void saved(String name, String mime, Uri u) {
        if (isFinishing() || isDestroyed()) return;
        new AlertDialog.Builder(this).setTitle(name).setMessage(R.string.saved)
                .setPositiveButton(R.string.open, (d, w) -> give(new Intent(Intent.ACTION_VIEW).setDataAndType(u, mime)))
                .setNegativeButton(R.string.send, (d, w) -> {
                    Intent s = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u);
                    s.setClipData(android.content.ClipData.newRawUri("", u));
                    give(Intent.createChooser(s.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), null));
                }).setNeutralButton(R.string.done, null).show();
    }

    private void give(Intent i) {
        try { startActivity(i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); } catch (ActivityNotFoundException e) { toast(R.string.no_app); }
    }

    // ---- notifications ------------------------------------------------------------------------------
    /** Every three seconds while the app is open: signed in → listen for news, signed out → stop. */
    private final Runnable watch = new Runnable() {
        @Override public void run() {
            if (!visible) return;
            boolean in = Crm.cookie() != null;
            if (!in && NewsService.running) stopService(new Intent(MainActivity.this, NewsService.class));
            if (in && shown) {
                if (!NewsService.running) NewsService.start(MainActivity.this);
                askOnce();
            }
            ui.postDelayed(this, 3_000);
        }
    };

    private boolean allowed() { return getSystemService(android.app.NotificationManager.class).areNotificationsEnabled(); }

    private void askOnce() {
        if (Crm.memory(this).getBoolean("asked", false)) return;
        Crm.memory(this).edit().putBoolean("asked", true).apply();
        if (Build.VERSION.SDK_INT >= 33 && !allowed()) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFY);
        else background();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] what, int[] how) {
        if (code == ASK_NOTIFY && how.length > 0 && how[0] == PackageManager.PERMISSION_GRANTED) background();
    }

    /** Without this the phone puts the app to sleep and news come late. */
    @SuppressLint("BatteryLife")
    private void background() {
        if (getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())) return;
        new AlertDialog.Builder(this).setTitle(R.string.back_title).setMessage(R.string.back_text).setNegativeButton(R.string.later, null)
                .setPositiveButton(R.string.allow, (d, w) -> {
                    try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
                    catch (ActivityNotFoundException e) { give(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
                }).show();
    }

    private void toast(int text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    /** What the pages of the CRM may ask the app for. */
    private class Bridge {
        @JavascriptInterface
        public void save(String name, String mime, String base64) {
            try {
                byte[] b = Base64.decode(base64, Base64.DEFAULT);
                if (b.length == 0) throw new java.io.IOException("empty");
                store(name == null || name.isEmpty() ? "nova" : name, mime, new java.io.ByteArrayInputStream(b));
            } catch (Exception e) { ui.post(() -> toast(R.string.not_loaded)); }
        }

        @JavascriptInterface
        public String notifications() { return allowed() && NewsService.running ? "on" : "off"; }

        @JavascriptInterface
        public void setup() {
            ui.post(() -> {
                if (allowed()) { NewsService.start(MainActivity.this); background(); }
                else give(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
            });
        }
    }
}
