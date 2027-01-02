package com.zoya.app

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Android Foreground Service for NEC.
 * Ensures the assistant audio session / WebSocket continuity remains stable while running.
 * Conforms strictly to Android 14/15 (API 34/35) foreground service type & permission rules.
 */
class ZoyaForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "zoya_assistant_channel"
        const val NOTIFICATION_ID = 1001

        const val ACTION_START = "com.zoya.app.action.START"
        const val ACTION_STOP = "com.zoya.app.action.STOP"

        @Volatile
        var isServiceRunning = false
            private set

        @Volatile
        var lastErrorMessage: String = ""
            private set

        fun hasMicrophonePermission(context: Context): Boolean {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
        }

        fun start(context: Context): Pair<Boolean, String> {
            lastErrorMessage = ""
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !hasMicrophonePermission(context)) {
                val msg = "Microphone permission is required before starting the background voice service on Android 11+."
                lastErrorMessage = msg
                return Pair(false, msg)
            }

            val intent = Intent(context, ZoyaForegroundService::class.java).apply {
                action = ACTION_START
            }
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
                Pair(true, "Background voice service started.")
            } catch (e: Exception) {
                val msg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && e is ForegroundServiceStartNotAllowedException) {
                    "Android blocked starting the background service from the background. Open NEC first and retry."
                } else {
                    "Unable to start background voice service: ${e.message ?: "unknown error"}"
                }
                lastErrorMessage = msg
                isServiceRunning = false
                Pair(false, msg)
            }
        }

        fun stop(context: Context) {
            val intent = Intent(context, ZoyaForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            isServiceRunning = false
            context.stopService(intent)
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopForegroundService()
            return START_NOT_STICKY
        }

        val started = startForegroundWithNotification()
        isServiceRunning = started
        if (!started) {
            stopSelf()
        }
        // Avoid invalid Android 15 background FGS restarts after system kill
        return START_NOT_STICKY
    }

    private fun startForegroundWithNotification(): Boolean {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        )

        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("NEC Active")
            .setContentText("Neural assistant online. Voice & quick actions ready.")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val hasMic = hasMicrophonePermission(this)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !hasMic) {
                    lastErrorMessage = "Microphone permission is missing; refusing microphone foreground service."
                    return false
                }
                val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                } else {
                    0
                }
                startForeground(NOTIFICATION_ID, notification, serviceType)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            lastErrorMessage = ""
            true
        } catch (se: SecurityException) {
            lastErrorMessage = "Android denied foreground microphone service: ${se.message ?: "permission missing"}"
            false
        } catch (e: Exception) {
            lastErrorMessage = "Foreground service failed to start: ${e.message ?: "unknown error"}"
            false
        }
    }

    private fun stopForegroundService() {
        isServiceRunning = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    override fun onDestroy() {
        super.onDestroy()
        isServiceRunning = false
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "NEC Assistant Service",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps NEC voice assistant responsive in the background."
                setShowBadge(false)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }
}
