package app.agenmobi.sms;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Base64;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

final class Bridge {
    private static final int PORT = 48763;
    private static final int BASE64 = Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final long TTL_MS = TimeUnit.MINUTES.toMillis(5);
    private static final int MAX_PENDING = 25;
    private static final Object QUEUE = new Object();
    private static final ReentrantLock DRAIN = new ReentrantLock();

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("bridge", Context.MODE_PRIVATE);
    }

    static String newKey() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.encodeToString(bytes, BASE64);
    }

    private static SharedPreferences pending(Context context) {
        return context.getSharedPreferences("pending_frames", Context.MODE_PRIVATE);
    }

    static void unpair(Context context) {
        synchronized (QUEUE) {
            settings(context).edit().remove("key").apply();
            pending(context).edit().clear().apply();
        }
    }

    private static byte[] encode(String pairingKey, JSONObject event) throws Exception {
        byte[] key = Base64.decode(pairingKey, BASE64);
        byte[] nonce = new byte[12];
        RANDOM.nextBytes(nonce);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        byte[] ciphertext = cipher.doFinal(event.toString().getBytes(StandardCharsets.UTF_8));
        return ByteBuffer.allocate(4 + nonce.length + ciphertext.length)
            .putInt(nonce.length + ciphertext.length).put(nonce).put(ciphertext).array();
    }

    // Keep encrypted frames until acknowledged, across USB disconnects and helper process restarts.
    static void forward(Context context, String key, JSONObject event) {
        try {
            String id = event.getLong("receivedAt") + ":" + event.getString("id");
            String frame = Base64.encodeToString(encode(key, event), BASE64);
            synchronized (QUEUE) {
                if (!key.equals(settings(context).getString("key", null))) return;
                SharedPreferences queue = pending(context);
                SharedPreferences.Editor edit = queue.edit();
                List<String> entries = prune(queue, edit);
                while (entries.size() >= MAX_PENDING) edit.remove(entries.remove(0));
                edit.putString(id, frame).commit();
            }
            flush(context, key);
        } catch (Exception invalid) {
            // A malformed frame must not interrupt delivery of later SMS broadcasts.
        }
    }

    static int ping(Context context, String key) {
        if (key == null) return -1;
        try {
            JSONObject ping = new JSONObject().put("kind", "ping");
            int reply = send(encode(key, ping));
            if (reply == 1) flush(context, key);
            return reply;
        } catch (Exception invalid) {
            return -1;
        }
    }

    // Some Android builds block the helper's loopback socket even when adb reverse is installed.
    // In that case the same encrypted frames can be read by the authorized USB shell.
    static void offerFrames(Context context, String key, android.os.Bundle status) {
        if (key == null) return;
        try {
            status.putString("usbPing", Base64.encodeToString(encode(key,
                new JSONObject().put("kind", "ping")), BASE64));
            synchronized (QUEUE) {
                if (!key.equals(settings(context).getString("key", null))) return;
                SharedPreferences queue = pending(context);
                SharedPreferences.Editor edit = queue.edit();
                List<String> entries = prune(queue, edit);
                edit.apply();
                StringBuilder batch = new StringBuilder();
                for (String id : entries.subList(0, Math.min(3, entries.size()))) {
                    if (batch.length() > 0) batch.append(';');
                    batch.append(id).append('.').append(queue.getString(id, ""));
                }
                status.putString("usbFrames", batch.toString());
            }
        } catch (Exception invalid) {
            // Invalid pairing keys cannot produce authenticated frames.
        }
    }

    static void acknowledge(Context context, String ids) {
        if (ids == null || !ids.matches("[0-9a-f:-]{38,54}(;[0-9a-f:-]{38,54}){0,2}")) return;
        synchronized (QUEUE) {
            SharedPreferences.Editor edit = pending(context).edit();
            for (String id : ids.split(";")) edit.remove(id);
            edit.apply();
        }
    }

    private static List<String> prune(SharedPreferences queue, SharedPreferences.Editor edit) {
        long now = System.currentTimeMillis();
        List<String> entries = new ArrayList<>();
        for (String id : queue.getAll().keySet()) {
            int separator = id.indexOf(':');
            long timestamp;
            try {
                timestamp = Long.parseLong(id.substring(0, separator));
            } catch (IllegalArgumentException | IndexOutOfBoundsException invalid) {
                edit.remove(id);
                continue;
            }
            if (now - timestamp >= TTL_MS || timestamp > now) edit.remove(id);
            else entries.add(id);
        }
        Collections.sort(entries);
        return entries;
    }

    private static void flush(Context context, String key) {
        if (!DRAIN.tryLock()) return;
        try {
            SharedPreferences queue = pending(context);
            List<String> entries;
            synchronized (QUEUE) {
                SharedPreferences.Editor edit = queue.edit();
                entries = prune(queue, edit);
                edit.apply();
            }
            long deadline = SystemClock.elapsedRealtime() + 1200;
            for (String id : entries) {
                if (SystemClock.elapsedRealtime() >= deadline) break;
                String frame;
                synchronized (QUEUE) {
                    if (!key.equals(settings(context).getString("key", null))) break;
                    frame = queue.getString(id, null);
                }
                if (frame == null) continue;
                int reply = send(Base64.decode(frame, BASE64));
                if (reply != 0 && reply != 1) break;
                synchronized (QUEUE) {
                    queue.edit().remove(id).apply();
                }
            }
        } finally {
            DRAIN.unlock();
        }
    }

    private static int send(byte[] frame) {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), PORT), 1000);
            socket.setSoTimeout(1200);
            OutputStream output = socket.getOutputStream();
            output.write(frame);
            output.flush();
            return socket.getInputStream().read();
        } catch (Exception unavailable) {
            return -1;
        }
    }
}
