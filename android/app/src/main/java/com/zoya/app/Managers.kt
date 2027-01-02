package com.zoya.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.provider.Settings
import org.json.JSONObject

class AccessibilityManager(private val context: Context) {
    fun isEnabled(): Boolean {
        return ZoyaAccessibilityService.isRunning()
    }

    fun readScreenText(): String {
        val service = ZoyaAccessibilityService.instance
        return service?.extractActiveScreenText() ?: "Accessibility Service is not enabled. Please enable NEC in Android Settings > Accessibility."
    }

    fun performAction(action: String, textToTap: String?): Boolean {
        val service = ZoyaAccessibilityService.instance ?: return false
        return service.performAction(action, textToTap)
    }

    fun performScreenAction(
        action: String,
        targetText: String?,
        text: String?,
        direction: String?,
        xPercent: Double,
        yPercent: Double,
        submit: Boolean
    ): Pair<Boolean, String> {
        val norm = action.trim().lowercase()
        val pointer = ZoyaScreenPointer.getInstance(context)
        val dm = context.resources.displayMetrics
        val w = dm.widthPixels.toFloat().coerceAtLeast(320f)
        val h = dm.heightPixels.toFloat().coerceAtLeast(480f)

        if (norm == "hide_pointer" || norm == "hide") {
            pointer.hide()
            return Pair(true, "Screen pointer hidden")
        }

        if (norm == "play" || norm == "pause" || norm == "next" || norm == "previous" || norm == "prev") {
            pointer.showAction(w * 0.5f, h * 0.5f, norm.replaceFirstChar { it.uppercase() })
            val ok = ZoyaAccessibilityService.performMediaKey(context, norm)
            return Pair(ok, "Media $norm executed")
        }

        val service = ZoyaAccessibilityService.instance
        if (service == null) {
            return Pair(false, "Enable NEC Accessibility Service in Android Settings to allow screen gestures.")
        }

        return service.executeScreenCommand(action, targetText, text, direction, xPercent, yPercent, submit)
    }
}

class OverlayManager(private val context: Context) {
    private val floatingHUD = ZoyaFloatingHUD.getInstance(context)

    fun hasPermission(): Boolean {
        return ZoyaFloatingHUD.hasOverlayPermission(context)
    }

    fun showOverlay(text: String? = null): Boolean {
        return floatingHUD.show(text ?: "NEC")
    }

    fun hideOverlay(): Boolean {
        return floatingHUD.hide()
    }

    fun updateState(listening: Boolean, speaking: Boolean, processing: Boolean, status: String?) {
        floatingHUD.updateState(listening, speaking, processing, status)
    }
}

class DeviceManager(private val context: Context) {
    private val appAliases: Map<String, List<String>> = mapOf(
        "yt" to listOf("youtube"),
        "youtube" to listOf("youtube"),
        "wa" to listOf("whatsapp", "whatsapp business"),
        "whatsapp" to listOf("whatsapp", "whatsapp business"),
        "insta" to listOf("instagram"),
        "ig" to listOf("instagram"),
        "fb" to listOf("facebook"),
        "tg" to listOf("telegram"),
        "playstore" to listOf("google play store", "play store"),
        "play store" to listOf("google play store", "play store"),
        "mail" to listOf("gmail", "email"),
        "email" to listOf("gmail", "email"),
        "calc" to listOf("calculator"),
        "map" to listOf("maps", "google maps"),
        "maps" to listOf("maps", "google maps"),
        "cam" to listOf("camera"),
        "camera" to listOf("camera"),
        "dialer" to listOf("phone", "contacts"),
        "phone" to listOf("phone", "dialer"),
        "sms" to listOf("messages", "messaging"),
        "messages" to listOf("messages", "messaging"),
        "gallery" to listOf("gallery", "photos", "google photos"),
        "photos" to listOf("photos", "google photos", "gallery"),
        "alarm" to listOf("clock", "alarms"),
        "clock" to listOf("clock"),
        "files" to listOf("files", "file manager", "my files"),
        "file manager" to listOf("files", "file manager", "my files"),
        "browser" to listOf("chrome", "browser", "brave", "firefox", "edge")
    )

    private fun normalizeCompact(input: String): String {
        return input.lowercase().replace(Regex("[^a-z0-9]"), "")
    }

    fun openApp(appName: String): Boolean {
        return openAppWithResult(appName).first
    }

    fun openAppWithResult(appName: String): Pair<Boolean, String> {
        val rawTarget = appName.trim()
        if (rawTarget.isEmpty()) {
            return Pair(false, "No app name provided.")
        }

        val pm: PackageManager = context.packageManager
        val cleanTarget = rawTarget.lowercase().replace(Regex("\\s+"), " ").trim()
        val compactTarget = normalizeCompact(cleanTarget)
        val allowSelf = cleanTarget == "nec" || cleanTarget == "nec assistant"
        val aliasCandidates = appAliases[cleanTarget] ?: appAliases[compactTarget] ?: emptyList()

        try {
            val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
            val resolveInfos = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.queryIntentActivities(launcherIntent, PackageManager.ResolveInfoFlags.of(0L))
            } else {
                @Suppress("DEPRECATION")
                pm.queryIntentActivities(launcherIntent, 0)
            }

            var bestScore = 0
            var bestLabel = ""
            var bestPackage = ""
            var bestActivity = ""

            for (ri in resolveInfos) {
                val ai = ri.activityInfo ?: continue
                val pkg = ai.packageName ?: continue
                if (!allowSelf && pkg == context.packageName) continue

                val label = ri.loadLabel(pm)?.toString()?.trim().orEmpty()
                if (label.isEmpty()) continue
                val lowerLabel = label.lowercase().replace(Regex("\\s+"), " ").trim()
                val compactLabel = normalizeCompact(lowerLabel)
                val pkgLower = pkg.lowercase()
                val pkgParts = pkgLower.split('.')

                var score = 0
                if (lowerLabel == cleanTarget) {
                    score = 1000
                } else if (compactTarget.isNotEmpty() && compactLabel == compactTarget) {
                    score = 950
                } else if (aliasCandidates.any { lowerLabel == it || compactLabel == normalizeCompact(it) }) {
                    score = 900
                } else if (pkgParts.any { it == compactTarget && compactTarget.length >= 3 }) {
                    score = 860
                } else if (lowerLabel.startsWith(cleanTarget)) {
                    score = 780 - (lowerLabel.length - cleanTarget.length).coerceAtMost(80)
                } else if (aliasCandidates.any { lowerLabel.contains(it) }) {
                    score = 720
                } else if (cleanTarget.length >= 3 && Regex("\\b${Regex.escape(cleanTarget)}\\b").containsMatchIn(lowerLabel)) {
                    score = 680 - (lowerLabel.length - cleanTarget.length).coerceAtMost(80)
                } else if (cleanTarget.length >= 3 && lowerLabel.contains(cleanTarget)) {
                    score = 540 - (lowerLabel.length - cleanTarget.length).coerceAtMost(80)
                } else if (compactTarget.length >= 3 && compactLabel.contains(compactTarget)) {
                    score = 480 - (compactLabel.length - compactTarget.length).coerceAtMost(80)
                }

                if (score > bestScore) {
                    bestScore = score
                    bestLabel = label
                    bestPackage = pkg
                    bestActivity = ai.name
                }
            }

            if (bestScore >= 400 && bestPackage.isNotEmpty()) {
                val launchIntent = pm.getLaunchIntentForPackage(bestPackage) ?: Intent(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_LAUNCHER)
                    setClassName(bestPackage, bestActivity)
                }
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                context.startActivity(launchIntent)
                return Pair(true, "Opened $bestLabel")
            }

            // Fallback: try direct package name if user/model passed one
            if (rawTarget.contains('.') && !rawTarget.contains(' ')) {
                val directIntent = pm.getLaunchIntentForPackage(rawTarget)
                if (directIntent != null) {
                    directIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                    context.startActivity(directIntent)
                    return Pair(true, "Opened $rawTarget")
                }
            }

            // Final fallback for device Settings requests
            if (cleanTarget == "settings" || cleanTarget == "android settings" || cleanTarget == "system settings") {
                val settingsIntent = Intent(Settings.ACTION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(settingsIntent)
                return Pair(true, "Opened Android Settings")
            }

            return Pair(false, "App '$rawTarget' was not found among installed apps on this device.")
        } catch (e: Exception) {
            return Pair(false, "Failed to open '$rawTarget': ${e.message ?: "unknown error"}")
        }
    }

    fun getDeviceInfo(): JSONObject {
        return JSONObject().apply {
            put("model", Build.MODEL)
            put("manufacturer", Build.MANUFACTURER)
            put("androidVersion", Build.VERSION.RELEASE)
            put("sdkInt", Build.VERSION.SDK_INT)
            put("device", Build.DEVICE)
        }
    }

    fun getBatteryStatus(): JSONObject {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val isCharging = bm?.isCharging ?: false

        return JSONObject().apply {
            put("level", level)
            put("isCharging", isCharging)
        }
    }

    fun getNetworkStatus(): JSONObject {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        var isConnected = false
        var connectionType = "none"

        if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val network = cm.activeNetwork
            val capabilities = cm.getNetworkCapabilities(network)
            if (capabilities != null) {
                isConnected = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                connectionType = when {
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                    else -> "other"
                }
            }
        }

        return JSONObject().apply {
            put("connected", isConnected)
            put("type", connectionType)
        }
    }

    fun readClipboard(): String {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        return cm?.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
    }

    fun writeClipboard(text: String): Boolean {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
        val clip = ClipData.newPlainText("NEC Assistant", text)
        cm.setPrimaryClip(clip)
        return true
    }
}
