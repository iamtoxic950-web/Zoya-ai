package com.zoya.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.File

@CapacitorPlugin(
    name = "ZoyaAndroidBridge",
    permissions = [
        Permission(
            alias = "storage",
            strings = [
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ]
        ),
        Permission(
            alias = "notifications",
            strings = [
                Manifest.permission.POST_NOTIFICATIONS
            ]
        )
    ]
)
class ZoyaAndroidBridge : Plugin() {

    private lateinit var dispatcher: FunctionDispatcher
    private val localBackupFileName = "zoya_local_data.json"

    override fun load() {
        super.load()
        dispatcher = FunctionDispatcher(context)
    }

    @PluginMethod
    fun isAndroidPlatform(call: PluginCall) {
        val ret = JSObject().apply {
            put("isAndroid", true)
            put("platform", "android")
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", context.packageName, null)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("success", true))
        } catch (e: Exception) {
            call.reject("Failed to open application settings: ${e.message}", e)
        }
    }

    @PluginMethod
    fun openAccessibilitySettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve(JSObject().put("success", true))
        } catch (e: Exception) {
            call.reject("Failed to open accessibility settings: ${e.message}", e)
        }
    }

    @PluginMethod
    fun isAccessibilityServiceEnabled(call: PluginCall) {
        val isEnabled = dispatcher.accessibilityManager.isEnabled()
        call.resolve(JSObject().put("enabled", isEnabled))
    }

    @PluginMethod
    fun getStorageStatus(call: PluginCall) {
        val scoped = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
        val legacyGranted = if (scoped) {
            true
        } else {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED &&
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE
                ) == PackageManager.PERMISSION_GRANTED
        }
        val backupFile = File(context.filesDir, localBackupFileName)
        call.resolve(
            JSObject().apply {
                put("granted", legacyGranted)
                put("scoped", scoped)
                put("hasBackupFile", backupFile.exists())
                put("path", backupFile.name)
            }
        )
    }

    @PluginMethod
    fun requestStoragePermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 11+ uses isolated app-private storage automatically without broad permissions
            call.resolve(JSObject().put("granted", true).put("scoped", true))
            return
        }
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            call.resolve(JSObject().put("granted", true).put("scoped", false))
            return
        }
        requestPermissionForAlias("storage", call, "storagePermissionCallback")
    }

    @PermissionCallback
    private fun storagePermissionCallback(call: PluginCall) {
        val granted = getPermissionState("storage") == PermissionState.GRANTED
        call.resolve(JSObject().put("granted", granted).put("scoped", false))
    }

    private fun isNotificationsGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    @PluginMethod
    fun checkNotificationPermission(call: PluginCall) {
        call.resolve(
            JSObject().apply {
                put("granted", isNotificationsGranted())
                put("required", Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
                put("sdkInt", Build.VERSION.SDK_INT)
            }
        )
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(JSObject().put("granted", true).put("required", false))
            return
        }
        if (isNotificationsGranted()) {
            call.resolve(JSObject().put("granted", true).put("required", true))
            return
        }
        requestPermissionForAlias("notifications", call, "notificationsPermissionCallback")
    }

    @PermissionCallback
    private fun notificationsPermissionCallback(call: PluginCall) {
        call.resolve(JSObject().put("granted", isNotificationsGranted()).put("required", true))
    }

    @PluginMethod
    fun getServiceStatuses(call: PluginCall) {
        val micGranted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        call.resolve(
            JSObject().apply {
                put("accessibilityEnabled", dispatcher.accessibilityManager.isEnabled())
                put("overlayGranted", dispatcher.overlayManager.hasPermission())
                put("foregroundRunning", ZoyaForegroundService.isServiceRunning)
                put("micGranted", micGranted)
                put("notificationsGranted", isNotificationsGranted())
                put("hudShowing", ZoyaFloatingHUD.getInstance(context).isShowing())
                put("sdkInt", Build.VERSION.SDK_INT)
                put("lastServiceError", ZoyaForegroundService.lastErrorMessage)
            }
        )
    }

    @PluginMethod
    fun saveLocalData(call: PluginCall) {
        val data = call.getString("data") ?: ""
        return try {
            val file = File(context.filesDir, localBackupFileName)
            file.writeText(data, Charsets.UTF_8)
            call.resolve(JSObject().put("success", true).put("path", file.name))
        } catch (e: Exception) {
            call.resolve(JSObject().put("success", false).put("message", e.message ?: "Write failed"))
        }
    }

    @PluginMethod
    fun loadLocalData(call: PluginCall) {
        return try {
            val file = File(context.filesDir, localBackupFileName)
            val data = if (file.exists()) file.readText(Charsets.UTF_8) else ""
            call.resolve(JSObject().put("success", file.exists()).put("data", data))
        } catch (e: Exception) {
            call.resolve(JSObject().put("success", false).put("data", ""))
        }
    }

    @PluginMethod
    fun checkOverlayPermission(call: PluginCall) {
        val granted = dispatcher.overlayManager.hasPermission()
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun requestOverlayPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (!Settings.canDrawOverlays(context)) {
                try {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:${context.packageName}")
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(intent)
                    call.resolve(JSObject().put("granted", false))
                    return
                } catch (e: Exception) {
                    call.reject("Failed to open overlay permission settings: ${e.message}", e)
                    return
                }
            }
        }
        call.resolve(JSObject().put("granted", true))
    }

    @PluginMethod
    fun showHUD(call: PluginCall) {
        val text = call.getString("text") ?: "NEC"
        val success = dispatcher.overlayManager.showOverlay(text)
        call.resolve(JSObject().put("success", success))
    }

    @PluginMethod
    fun hideHUD(call: PluginCall) {
        val success = dispatcher.overlayManager.hideOverlay()
        call.resolve(JSObject().put("success", success))
    }

    @PluginMethod
    fun updateHUDState(call: PluginCall) {
        val listening = call.getBoolean("listening", false) ?: false
        val speaking = call.getBoolean("speaking", false) ?: false
        val processing = call.getBoolean("processing", false) ?: false
        val statusText = call.getString("statusText")
        val stateName = call.getString("stateName")
        val subtitle = call.getString("subtitle")
        val body = call.getString("body") ?: call.getString("transcript")
        val progress = call.getInt("progress", -1) ?: -1

        dispatcher.overlayManager.updateState(
            listening,
            speaking,
            processing,
            statusText,
            stateName,
            subtitle,
            body,
            progress
        )
        call.resolve(JSObject().put("success", true))
    }

    @PluginMethod
    fun startForegroundService(call: PluginCall) {
        val (ok, message) = ZoyaForegroundService.start(context)
        call.resolve(
            JSObject().apply {
                put("success", ok)
                put("running", ZoyaForegroundService.isServiceRunning)
                put("message", message)
            }
        )
    }

    @PluginMethod
    fun stopForegroundService(call: PluginCall) {
        try {
            ZoyaForegroundService.stop(context)
            call.resolve(JSObject().put("success", true).put("running", false))
        } catch (e: Exception) {
            call.resolve(JSObject().put("success", false).put("message", e.message ?: "Failed to stop service"))
        }
    }

    @PluginMethod
    fun isForegroundServiceRunning(call: PluginCall) {
        call.resolve(JSObject().put("running", ZoyaForegroundService.isServiceRunning))
    }

    @PluginMethod
    fun isMacroDroidAvailable(call: PluginCall) {
        val available = dispatcher.macroDroidBridge.isAvailable()
        call.resolve(JSObject().put("available", available))
    }

    @PluginMethod
    fun getMacroDroidStatus(call: PluginCall) {
        val status = dispatcher.macroDroidBridge.getStatus()
        call.resolve(
            JSObject().apply {
                put("installed", status.optBoolean("installed", false))
                put("receiverReady", status.optBoolean("receiverReady", false))
                put("available", status.optBoolean("available", false))
                put("packageName", status.optString("packageName", MacroDroidBridge.MACRODROID_PACKAGE_NAME))
                put("action", status.optString("action", MacroDroidBridge.ACTION_MACRODROID_COMMAND))
            }
        )
    }

    @PluginMethod
    fun openMacroDroid(call: PluginCall) {
        val res = dispatcher.macroDroidBridge.openMacroDroid()
        call.resolve(
            JSObject().apply {
                put("success", res.optBoolean("success", false))
                put("opened", res.optString("opened", "none"))
                put("message", res.optString("message", ""))
            }
        )
    }

    @PluginMethod
    fun testMacroDroidConnection(call: PluginCall) {
        val res = dispatcher.macroDroidBridge.sendTestPing()
        call.resolve(
            JSObject().apply {
                put("success", res.optBoolean("success", false))
                put("action", res.optString("action", "PING_TEST"))
                put("message", res.optString("message", ""))
            }
        )
    }

    @PluginMethod
    fun executeMacroDroidCommand(call: PluginCall) {
        val action = call.getString("action") ?: call.getString("command") ?: ""
        val target = call.getString("target")
        val value = call.getString("value")
        val text = call.getString("text")

        val resJson = dispatcher.macroDroidBridge.executeCommand(action, target, value, text)
        val ret = JSObject().apply {
            put("success", resJson.optBoolean("success", false))
            put("action", resJson.optString("action", action))
            put("message", resJson.optString("message", ""))
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun dispatchFunction(call: PluginCall) {
        val name = call.getString("name")
        val args = call.getObject("args") ?: JSObject()

        if (name == null) {
            call.reject("Must provide a function name")
            return
        }

        try {
            val result = dispatcher.dispatch(name, args)
            val ret = JSObject().apply {
                put("result", result)
            }
            call.resolve(ret)
        } catch (e: Exception) {
            call.reject(e.message, e)
        }
    }
}
