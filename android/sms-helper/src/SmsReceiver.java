package app.agenmobi.sms;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.telephony.SubscriptionManager;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

public final class SmsReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        String key = Bridge.settings(context).getString("key", null);
        if (key == null) return;
        SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (parts == null || parts.length == 0 || parts[0] == null) return;
        StringBuilder body = new StringBuilder();
        for (SmsMessage part : parts) {
            if (part == null || part.getDisplayMessageBody() == null) return;
            body.append(part.getDisplayMessageBody());
        }
        if (body.length() == 0 || body.length() > 8192) return;
        JSONObject event = new JSONObject();
        try {
            event.put("kind", "sms");
            event.put("id", UUID.randomUUID().toString());
            event.put("body", body.toString());
            event.put("sender", parts[0].getDisplayOriginatingAddress());
            event.put("receivedAt", System.currentTimeMillis());
            int slot = simSlot(intent);
            event.put("slot", slot == -1 ? JSONObject.NULL : slot + 1);
        } catch (JSONException invalid) {
            return;
        }
        PendingResult pending = goAsync();
        Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                Bridge.forward(app, key, event);
            } finally {
                pending.finish();
            }
        }, "sms-bridge-receive").start();
    }

    private static int simSlot(Intent intent) {
        int slot = intent.getIntExtra(SubscriptionManager.EXTRA_SLOT_INDEX, -1);
        int legacy = intent.getIntExtra("slot", -1);
        if (slot >= 0 && legacy >= 0 && slot != legacy) return -1;
        int reported = slot >= 0 ? slot : legacy;
        if (reported < 0 && Build.VERSION.SDK_INT >= 29) {
            int subscription = intent.getIntExtra(SubscriptionManager.EXTRA_SUBSCRIPTION_INDEX,
                intent.getIntExtra("subscription", SubscriptionManager.INVALID_SUBSCRIPTION_ID));
            if (subscription >= 0) reported = SubscriptionManager.getSlotIndex(subscription);
        }
        return reported >= 0 && reported <= 3 ? reported : -1;
    }
}
