package app.agenmobi.sms;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;

public final class SetupActivity extends Activity {
    private TextView status;
    private TextView keyText;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        int pad = Math.round(20 * getResources().getDisplayMetrics().density);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(pad, pad, pad, pad);
        TextView title = new TextView(this);
        title.setText("AgenMobi 短信助手");
        title.setTextSize(22);
        layout.addView(title);
        TextView description = new TextView(this);
        description.setText("配对后，新收到的短信通过 USB 发送到配对的 Mac。");
        layout.addView(description);
        status = new TextView(this);
        layout.addView(status);

        Button permission = new Button(this);
        permission.setText("授权接收短信");
        permission.setOnClickListener(view -> requestPermissions(new String[] {Manifest.permission.RECEIVE_SMS}, 1));
        layout.addView(permission);

        keyText = new TextView(this);
        keyText.setTextIsSelectable(true);
        Button show = new Button(this);
        show.setText("显示配对密钥");
        show.setOnClickListener(view -> {
            String key = Bridge.settings(this).getString("key", null);
            if (key == null) {
                key = Bridge.newKey();
                Bridge.settings(this).edit().putString("key", key).apply();
            }
            keyText.setText(key);
            updateStatus();
        });
        layout.addView(show);
        layout.addView(keyText);

        Button test = new Button(this);
        test.setText("测试 Mac 连接");
        test.setOnClickListener(view -> {
            String key = Bridge.settings(this).getString("key", null);
            test.setEnabled(false);
            new Thread(() -> {
                boolean connected = Bridge.send(key, new JSONObject(java.util.Collections.singletonMap("kind", "ping")));
                runOnUiThread(() -> {
                    status.setText(connected ? "Mac 已收到连接测试" : "Mac 未响应，请检查 USB 和配对密钥");
                    test.setEnabled(true);
                });
            }, "sms-bridge-test").start();
        });
        layout.addView(test);

        Button disconnect = new Button(this);
        disconnect.setText("停止转发并清除配对");
        disconnect.setOnClickListener(view -> {
            Bridge.settings(this).edit().remove("key").apply();
            keyText.setText("");
            updateStatus();
        });
        layout.addView(disconnect);
        setContentView(layout);
    }

    @Override protected void onResume() {
        super.onResume();
        updateStatus();
    }

    @Override protected void onPause() {
        super.onPause();
        keyText.setText("");
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        updateStatus();
    }

    private void updateStatus() {
        boolean granted = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        boolean configured = Bridge.settings(this).contains("key");
        status.setText((granted ? "已授权接收短信" : "还未授权接收短信") + (configured ? " · 已生成配对密钥" : ""));
    }
}
