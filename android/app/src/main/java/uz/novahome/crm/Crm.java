package uz.novahome.crm;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.CookieManager;

import java.util.UUID;

/** The address of the CRM, the login (the same cookie the pages use) and what the app remembers. */
final class Crm {
    static final String BASE = BuildConfig.BASE;
    static final String HOME = BASE + "/crm/";
    private static final Uri ROOT = Uri.parse(BASE);

    private Crm() { }

    static boolean own(Uri u) {
        return u != null && ROOT.getScheme().equals(u.getScheme()) && ROOT.getAuthority().equals(u.getAuthority());
    }

    /** An address that may be opened inside the app: a page of the CRM and nothing else. */
    static String page(String url) {
        if (url == null) return HOME;
        Uri u = Uri.parse(url.startsWith("/") && !url.startsWith("//") ? BASE + url : url);
        return own(u) && u.getPath() != null && u.getPath().startsWith("/crm") ? u.toString() : HOME;
    }

    /** null = nobody is signed in. */
    static String cookie() {
        String c = CookieManager.getInstance().getCookie(HOME);
        return c != null && c.contains("nh_crm=") ? c : null;
    }

    static SharedPreferences memory(Context c) {
        return c.getSharedPreferences("app", Context.MODE_PRIVATE);
    }

    static String device(Context c) {
        SharedPreferences m = memory(c);
        String id = m.getString("device", null);
        if (id == null) m.edit().putString("device", id = UUID.randomUUID().toString()).apply();
        return id;
    }
}
