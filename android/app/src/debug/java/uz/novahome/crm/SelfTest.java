package uz.novahome.crm;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;

import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.concurrent.atomic.AtomicReference;

/** Test build only. adb shell am instrument -w -e file /api/… uz.novahome.crm/.SelfTest — files and photos without touching the screen. */
public class SelfTest extends Instrumentation {
    private final Bundle out = new Bundle();
    private Bundle args;
    private MainActivity a;

    @Override public void onCreate(Bundle b) { super.onCreate(b); args = b; start(); }

    private interface Step { String run() throws Exception; }

    private void step(String name, Step s) {
        String r;
        try { r = s.run(); } catch (Throwable e) { r = "FAIL " + e; }
        out.putString(name, r);
    }

    private static Method m(String name, Class<?>... types) throws Exception { Method x = MainActivity.class.getDeclaredMethod(name, types); x.setAccessible(true); return x; }

    private String inDownloads(String part) throws Exception {
        for (int i = 0; i < 40; i++) {
            try (Cursor c = getTargetContext().getContentResolver().query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[]{"_id", "_display_name", "mime_type", "_size"}, "_display_name LIKE ?", new String[]{"%" + part + "%"}, "_id DESC")) {
                if (c != null && c.moveToFirst() && c.getLong(3) > 0) return "OK " + c.getString(1) + " " + c.getString(2) + " " + c.getLong(3) + " bytes";
            }
            SystemClock.sleep(500);
        }
        return "FAIL not in Downloads";
    }

    private String pick(String[] types, boolean capture, boolean many, String expect, boolean writePhoto) throws Exception {
        AtomicReference<Uri[]> got = new AtomicReference<>();
        AtomicReference<Intent> asked = new AtomicReference<>();
        Uri file = Uri.parse("content://media/external/images/media/1");
        ActivityMonitor mon = new ActivityMonitor() {
            @Override public ActivityResult onStartActivity(Intent i) {
                asked.set(i);
                if (!writePhoto) return new ActivityResult(Activity.RESULT_OK, new Intent().setData(file));
                Uri to = i.getParcelableExtra(MediaStore.EXTRA_OUTPUT);
                try (OutputStream o = getTargetContext().getContentResolver().openOutputStream(to)) { o.write(new byte[]{(byte) 0xFF, (byte) 0xD8, 1, 2, 3}); } catch (Exception e) { return null; }
                return new ActivityResult(Activity.RESULT_OK, null);
            }
        };
        addMonitor(mon);
        WebChromeClient.FileChooserParams p = new WebChromeClient.FileChooserParams() {
            @Override public int getMode() { return many ? MODE_OPEN_MULTIPLE : MODE_OPEN; }
            @Override public String[] getAcceptTypes() { return types; }
            @Override public boolean isCaptureEnabled() { return capture; }
            @Override public CharSequence getTitle() { return null; }
            @Override public String getFilenameHint() { return null; }
            @Override public Intent createIntent() { return null; }
        };
        Method pick = m("pick", ValueCallback.class, WebChromeClient.FileChooserParams.class);
        ValueCallback<Uri[]> cb = got::set;
        runOnMainSync(() -> { try { pick.invoke(a, cb, p); } catch (Exception e) { throw new RuntimeException(e); } });
        for (int i = 0; i < 60 && got.get() == null; i++) SystemClock.sleep(250);
        removeMonitor(mon);
        if (got.get() == null) return "FAIL no answer, intent " + asked.get();
        Uri u = got.get()[0];
        String what = asked.get().getAction();
        if (writePhoto) try (InputStream in = getTargetContext().getContentResolver().openInputStream(u)) { if (in.read() != 0xFF) return "FAIL photo is empty"; }
        else {
            Intent inner = asked.get().getParcelableExtra(Intent.EXTRA_INTENT);
            android.os.Parcelable[] cam = asked.get().getParcelableArrayExtra(Intent.EXTRA_INITIAL_INTENTS);
            what += " " + inner.getType() + " " + java.util.Arrays.toString(inner.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)) + " many=" + inner.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false) + " camera=" + (cam != null);
        }
        return (what.contains(expect) ? "OK " : "FAIL ") + what + " → " + u.getAuthority();
    }

    @Override
    public void onStart() {
        Crm.memory(getTargetContext()).edit().putBoolean("asked", true).commit();
        a = (MainActivity) startActivitySync(new Intent(getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        step("1 camera", () -> pick(new String[]{"image/*"}, true, false, "IMAGE_CAPTURE", true));
        step("2 passport file", () -> pick(new String[]{"image/*", ".heic", ".heif", "application/pdf"}, false, false, "application/pdf", false));
        step("3 many files", () -> pick(new String[]{""}, false, true, "many=true camera=true", false));
        step("4 made by the page", () -> { m("store", String.class, String.class, InputStream.class).invoke(a, "Счёт 7/1", "application/pdf", new java.io.ByteArrayInputStream("%PDF-1.4".getBytes())); return inDownloads("7_1.pdf"); });
        String file = args.getString("file"), name = args.getString("name");
        if (file != null) step("5 from the CRM", () -> { Method d = m("download", String.class, String.class, String.class); runOnMainSync(() -> { try { d.invoke(a, Crm.BASE + file, null, null); } catch (Exception e) { throw new RuntimeException(e); } }); return inDownloads(name); });
        step("6 addresses", () -> {
            String[][] t = {{"/crm/#messages/5", Crm.HOME + "#messages/5"}, {"https://evil.example/crm/", Crm.HOME}, {"//evil.example/crm/", Crm.HOME}, {"javascript:alert(1)", Crm.HOME}, {null, Crm.HOME}, {Crm.BASE + "@evil.example/crm/", Crm.HOME}};
            for (String[] x : t) if (!Crm.page(x[0]).equals(x[1])) return "FAIL " + x[0] + " → " + Crm.page(x[0]);
            return "OK";
        });
        finish(Activity.RESULT_OK, out);
    }
}
