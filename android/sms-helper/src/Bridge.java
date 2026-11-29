package app.agenmobi.sms;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

final class Bridge {
    private static final int PORT = 48763;
    private static final int BASE64 = Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING;
    private static final SecureRandom RANDOM = new SecureRandom();

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("bridge", Context.MODE_PRIVATE);
    }

    static String newKey() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.encodeToString(bytes, BASE64);
    }

    // Only the paired Mac can decrypt the message. The ADB reverse tunnel exposes a device-local port.
    static boolean send(String pairingKey, JSONObject event) {
        if (pairingKey == null) return false;
        try {
            byte[] key = Base64.decode(pairingKey, BASE64);
            byte[] nonce = new byte[12];
            RANDOM.nextBytes(nonce);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
            byte[] ciphertext = cipher.doFinal(event.toString().getBytes(StandardCharsets.UTF_8));
            byte[] frame = ByteBuffer.allocate(4 + nonce.length + ciphertext.length)
                .putInt(nonce.length + ciphertext.length).put(nonce).put(ciphertext).array();
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), PORT), 1500);
                socket.setSoTimeout(1800);
                OutputStream output = socket.getOutputStream();
                output.write(frame);
                output.flush();
                return socket.getInputStream().read() == 1;
            }
        } catch (Exception unavailable) {
            return false;
        }
    }
}
