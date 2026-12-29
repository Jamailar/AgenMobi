package app.agenmobi.sms;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Build;
import android.os.Bundle;
import android.telephony.SmsManager;
import android.telephony.SubscriptionManager;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** Only an authorized ADB shell can start a fixed carrier balance query. */
public final class BalanceQueryProvider extends ContentProvider {
    private static final int SHELL_UID = 2000;
    private static final int ACCEPTED = 1;
    private static final int PENDING = 2;
    private static final int FAILED = 3;
    private static final int PERMISSION = 4;
    private static final int INVALID = 5;

    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String carrier, Bundle extras) {
        if (Binder.getCallingUid() != SHELL_UID) throw new SecurityException("ADB shell only");
        if ("bridgeStatus".equals(method)) {
            long identity = Binder.clearCallingIdentity();
            try { return bridgeStatus(getContext()); }
            finally { Binder.restoreCallingIdentity(identity); }
        }
        if ("bridgeAck".equals(method)) {
            long identity = Binder.clearCallingIdentity();
            try { Bridge.acknowledge(getContext(), carrier); }
            finally { Binder.restoreCallingIdentity(identity); }
            return new Bundle();
        }
        if (!"queryBalance".equals(method) || extras == null
            || (!"10001".equals(carrier) && !"10010".equals(carrier) && !"10086".equals(carrier))) {
            return result(INVALID);
        }
        int subscription = extras.getInt("subscription", SubscriptionManager.INVALID_SUBSCRIPTION_ID);
        if (subscription < 0) return result(INVALID);
        Context context = getContext();
        if (context.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            return result(PERMISSION);
        }

        long identity = Binder.clearCallingIdentity();
        try { return send(context, carrier, subscription); }
        finally { Binder.restoreCallingIdentity(identity); }
    }

    private static Bundle bridgeStatus(Context context) {
        Bundle status = new Bundle();
        status.putBoolean("receiveSms", context.checkSelfPermission(Manifest.permission.RECEIVE_SMS)
            == PackageManager.PERMISSION_GRANTED);
        status.putBoolean("sendSms", context.checkSelfPermission(Manifest.permission.SEND_SMS)
            == PackageManager.PERMISSION_GRANTED);
        String key = Bridge.settings(context).getString("key", null);
        int reply = Bridge.ping(context, key);
        status.putBoolean("paired", key != null);
        status.putBoolean("reachable", reply == 1);
        status.putBoolean("keyRejected", reply == 0);
        if (reply == -1) Bridge.offerFrames(context, key, status);
        return status;
    }

    private static Bundle send(Context context, String carrier, int subscription) {
        String action = "app.agenmobi.sms.BALANCE_SENT." + UUID.randomUUID();
        CountDownLatch completed = new CountDownLatch(1);
        AtomicInteger radioCode = new AtomicInteger();
        BroadcastReceiver sent = new BroadcastReceiver() {
            @Override public void onReceive(Context ignored, Intent intent) {
                radioCode.set(getResultCode());
                completed.countDown();
            }
        };
        IntentFilter filter = new IntentFilter(action);
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(sent, filter, Context.RECEIVER_NOT_EXPORTED);
        else context.registerReceiver(sent, filter);
        try {
            PendingIntent callback = PendingIntent.getBroadcast(context, 0,
                new Intent(action).setPackage(context.getPackageName()),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
            SmsManager manager = Build.VERSION.SDK_INT >= 31
                ? context.getSystemService(SmsManager.class).createForSubscriptionId(subscription)
                : SmsManager.getSmsManagerForSubscriptionId(subscription);
            manager.sendTextMessage(carrier, null, "102", callback, null);
            if (!completed.await(6500, TimeUnit.MILLISECONDS)) return result(PENDING);
            if (radioCode.get() == Activity.RESULT_OK) return result(ACCEPTED);
            Bundle failure = result(FAILED);
            failure.putInt("radioCode", radioCode.get());
            return failure;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return result(PENDING);
        } catch (SecurityException denied) {
            return result(PERMISSION);
        } catch (RuntimeException failure) {
            return result(FAILED);
        } finally {
            context.unregisterReceiver(sent);
        }
    }

    private static Bundle result(int code) {
        Bundle result = new Bundle();
        result.putInt("status", code);
        return result;
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        throw new UnsupportedOperationException();
    }
    @Override public String getType(Uri uri) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) {
        throw new UnsupportedOperationException();
    }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
