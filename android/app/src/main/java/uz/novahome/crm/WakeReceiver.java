package uz.novahome.crm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The phone was switched on, the app was updated or a quarter of an hour has passed. */
public class WakeReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        if (Crm.cookie() != null) NewsService.start(c);
    }
}
