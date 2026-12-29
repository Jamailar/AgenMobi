package app.agenmobi.sms;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class SetupActivity extends Activity {
    private TextView status;
    private TextView keyText;
    private Button permission;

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
        description.setText("配对后，新收到的短信通过 USB 发送到配对的电脑。");
        layout.addView(description);
        status = new TextView(this);
        layout.addView(status);

        permission = new Button(this);
        permission.setText("授权短信收发");
        permission.setOnClickListener(view -> {
            if (Bridge.settings(this).getBoolean("requestedSmsPermissions", false)
                && !shouldShowRequestPermissionRationale(Manifest.permission.RECEIVE_SMS)
                && !shouldShowRequestPermissionRationale(Manifest.permission.SEND_SMS)) {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getPackageName())));
                return;
            }
            requestPermissions(new String[] {Manifest.permission.RECEIVE_SMS, Manifest.permission.SEND_SMS}, 1);
        });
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
        test.setText("测试电脑连接");
        test.setOnClickListener(view -> {
            String key = Bridge.settings(this).getString("key", null);
            test.setEnabled(false);
            new Thread(() -> {
                int reply = Bridge.ping(this, key);
                runOnUiThread(() -> {
                    status.setText(reply == 1 ? "电脑已收到连接测试"
                        : reply == 0 ? "电脑拒绝了当前配对密钥，请重新配对"
                        : "电脑未响应，请检查 USB 和桌面应用");
                    test.setEnabled(true);
                });
            }, "sms-bridge-test").start();
        });
        layout.addView(test);

        Button disconnect = new Button(this);
        disconnect.setText("停止转发并清除配对");
        disconnect.setOnClickListener(view -> {
            Bridge.unpair(this);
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
        if (request == 1 && results.length > 0) {
            Bridge.settings(this).edit().putBoolean("requestedSmsPermissions", true).apply();
        }
        updateStatus();
    }

    private void updateStatus() {
        boolean receive = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        boolean send = checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED;
        boolean configured = Bridge.settings(this).contains("key");
        permission.setEnabled(!receive || !send);
        status.setText((receive ? "可接收短信" : "缺少接收短信权限") + " · "
            + (send ? "可发送余额查询" : "缺少发送短信权限")
            + (configured ? " · 已生成配对密钥" : ""));
    }
}
