package com.taskloot.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONObject;

/**
 * 前台服务：本地 HTTP 桥接（127.0.0.1:8765）+ 唯一的亮屏计时器。
 * 计时不依赖 WebView 是否可见：前台/后台/其他 App 均由这里用单调时钟累计，
 * 息屏/亮屏通过系统广播精确切分时间区间。
 */
public class BridgeService extends Service {

    public static final String CHANNEL_ID = "taskloot_bridge";
    public static final int NOTIFICATION_ID = 1001;

    private static volatile boolean uiForeground = false;
    private static volatile TickListener tickListener;

    public interface TickListener {
        void onTick(String json);
    }

    private final Object timerLock = new Object();
    private HandlerThread timerThread;
    private Handler timerHandler;
    private StateStore store;
    private boolean screenOn = false;
    private long lastAccrualMs = 0L;
    private String lastTimerNotifText = null;
    private BroadcastReceiver screenReceiver;

    /** 仅用于通知原生是否把 tick 推送给 MainActivity 的 WebView。 */
    public static void setUiForeground(boolean visible) {
        uiForeground = visible;
    }

    public static void setTickListener(TickListener listener) {
        tickListener = listener;
    }

    private final Runnable timerRunnable = new Runnable() {
        @Override
        public void run() {
            long now = SystemClock.elapsedRealtime();
            StateStore.TickResult res = null;
            synchronized (timerLock) {
                if (screenOn && now > lastAccrualMs) {
                    long dtMs = now - lastAccrualMs;
                    lastAccrualMs = now;
                    if (dtMs > 0) {
                        res = store.tickActiveTime(dtMs);
                    }
                }
            }
            if (res != null) {
                updateTimerNotification(res);
                pushTickToUi(res);
            }
            Handler h = timerHandler;
            if (h != null) {
                h.postDelayed(this, 1000L);
            }
        }
    };

    private boolean isScreenOn() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isInteractive();
    }

    private void settleOnScreenOff(long now) {
        StateStore.TickResult res = null;
        synchronized (timerLock) {
            if (screenOn && now > lastAccrualMs) {
                long dtMs = now - lastAccrualMs;
                lastAccrualMs = now;
                if (dtMs > 0) {
                    res = store.tickActiveTime(dtMs);
                }
            }
            screenOn = false;
        }
        if (res != null) {
            pushTickToUi(res);
        }
        setNotificationText("熄屏暂停 · 等待亮屏计时");
    }

    private void onScreenOn(long now) {
        synchronized (timerLock) {
            lastAccrualMs = now;
            screenOn = true;
        }
    }

    private void updateTimerNotification(StateStore.TickResult res) {
        String text;
        if (res.hasActive) {
            text = "亮屏计时中：" + res.title + (res.reachedTarget ? "（已达标）" : "");
        } else {
            text = getString(R.string.notif_text);
        }
        setNotificationText(text);
    }

    private void setNotificationText(String text) {
        if (text == null || text.equals(lastTimerNotifText)) return;
        lastTimerNotifText = text;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }

    private void pushTickToUi(StateStore.TickResult res) {
        if (!uiForeground || res == null || !res.hasActive) return;
        TickListener l = tickListener;
        if (l == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("active", true);
            o.put("id", res.goalId);
            o.put("activeSec", res.activeSec);
            o.put("targetSec", res.targetSec);
            o.put("title", res.title);
            o.put("reachedTarget", res.reachedTarget);
            o.put("todayRunMs", res.todayRunMs);
            o.put("runDate", res.runDate);
            l.onTick(o.toString());
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        store = StateStore.get(this);
        createChannel();
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
        try {
            LocalServer.start(this);
        } catch (Exception ignored) {
        }

        screenOn = isScreenOn();
        lastAccrualMs = SystemClock.elapsedRealtime();
        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || intent.getAction() == null) return;
                String action = intent.getAction();
                long now = SystemClock.elapsedRealtime();
                if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                    settleOnScreenOff(now);
                } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                    onScreenOn(now);
                }
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(screenReceiver, filter, Context.RECEIVER_EXPORTED);
        } else {
            registerReceiver(screenReceiver, filter);
        }

        timerThread = new HandlerThread("taskloot-timer");
        timerThread.start();
        timerHandler = new Handler(timerThread.getLooper());
        timerHandler.postDelayed(timerRunnable, 1000L);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (timerHandler != null) timerHandler.removeCallbacksAndMessages(null);
        if (timerThread != null) timerThread.quitSafely();
        if (screenReceiver != null) {
            try {
                unregisterReceiver(screenReceiver);
            } catch (Exception ignored) {
            }
            screenReceiver = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.notif_channel),
                    NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription(getString(R.string.notif_text));
            ch.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification() {
        return buildNotification(getString(R.string.notif_text));
    }

    private Notification buildNotification(String text) {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, intent, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setSmallIcon(R.drawable.ic_notif)
                .setContentTitle(getString(R.string.notif_title))
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(pi);
        return b.build();
    }
}
