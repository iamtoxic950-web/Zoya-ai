package com.zoya.app

import android.content.Context
import com.getcapacitor.JSObject

class FunctionDispatcher(private val context: Context) {

    val accessibilityManager = AccessibilityManager(context)
    val overlayManager = OverlayManager(context)
    val deviceManager = DeviceManager(context)
    val macroDroidBridge = MacroDroidBridge(context)

    fun dispatch(name: String, args: JSObject): JSObject {
        val result = JSObject()

        when (name) {
            "executeMacroDroidCommand" -> {
                val action = args.getString("action") ?: args.getString("command") ?: ""
                val target = args.getString("target")
                val value = args.getString("value")
                val text = args.getString("text")

                val resJson = macroDroidBridge.executeCommand(action, target, value, text)
                result.put("success", resJson.optBoolean("success", false))
                result.put("action", resJson.optString("action", action))
                result.put("message", resJson.optString("message", ""))
            }
            "isMacroDroidAvailable" -> {
                result.put("available", macroDroidBridge.isAvailable())
            }
            "openApp" -> {
                val appName = args.getString("appName") ?: ""
                val (ok, message) = deviceManager.openAppWithResult(appName)
                result.put("success", ok)
                result.put("message", message)
            }
            "showOverlay" -> {
                val text = args.getString("text")
                result.put("success", overlayManager.showOverlay(text))
            }
            "hideOverlay" -> {
                result.put("success", overlayManager.hideOverlay())
            }
            "readScreenText" -> {
                val snapshot = accessibilityManager.readScreenSnapshot()
                result.put("success", snapshot.optBoolean("success", false))
                result.put("text", accessibilityManager.readScreenText())
                result.put("snapshot", snapshot)
                if (!snapshot.optBoolean("success", false)) {
                    result.put("message", snapshot.optString("error", "Unable to read screen."))
                }
            }
            "readScreenSnapshot" -> {
                val snapshot = accessibilityManager.readScreenSnapshot()
                result.put("success", snapshot.optBoolean("success", false))
                result.put("snapshot", snapshot)
                if (!snapshot.optBoolean("success", false)) {
                    result.put("message", snapshot.optString("error", "Unable to read screen snapshot."))
                }
            }
            "takeScreenshot" -> {
                val (ok, meta) = accessibilityManager.takeScreenshot()
                result.put("success", ok)
                result.put("screenshot", meta)
                result.put("message", meta.optString("message", meta.optString("error", "")))
            }
            "performAccessibilityAction" -> {
                val action = args.getString("action") ?: ""
                val textToTap = args.getString("textToTap")
                val confirmed = args.optBoolean("confirmed", false)
                result.put("success", accessibilityManager.performAction(action, textToTap, confirmed))
            }
            "performScreenAction" -> {
                val action = args.getString("action") ?: "tap"
                val targetText = args.getString("targetText")
                val text = args.getString("text")
                val direction = args.getString("direction")
                val xPct = if (args.has("xPercent") && !args.isNull("xPercent")) args.optDouble("xPercent", -1.0) else -1.0
                val yPct = if (args.has("yPercent") && !args.isNull("yPercent")) args.optDouble("yPercent", -1.0) else -1.0
                val submit = args.optBoolean("submit", false)
                val confirmed = args.optBoolean("confirmed", false)

                val (ok, message) = accessibilityManager.performScreenAction(
                    action,
                    targetText,
                    text,
                    direction,
                    xPct,
                    yPct,
                    submit,
                    confirmed
                )
                result.put("success", ok)
                result.put("message", message)
                if (message.startsWith("CONFIRMATION_REQUIRED:")) {
                    result.put("requiresConfirmation", true)
                }
            }
            "setAlarm" -> {
                val hour = args.optInt("hour", 7)
                val minute = args.optInt("minute", 0)
                val label = args.getString("label") ?: ""
                val (ok, message) = deviceManager.setAlarm(hour, minute, label)
                result.put("success", ok)
                result.put("message", message)
            }
            "openCamera" -> {
                val mode = args.getString("mode") ?: "photo"
                val (ok, message) = deviceManager.openCamera(mode)
                result.put("success", ok)
                result.put("message", message)
            }
            "youtubeSearch" -> {
                val query = args.getString("query") ?: ""
                val (ok, message) = deviceManager.youtubeSearch(query)
                result.put("success", ok)
                result.put("message", message)
            }
            "openWhatsAppChat" -> {
                val phone = args.getString("phone")
                val messageText = args.getString("message")
                val (ok, message) = deviceManager.openWhatsAppChat(phone, messageText)
                result.put("success", ok)
                result.put("message", message)
            }
            "openSettingsScreen" -> {
                val section = args.getString("section") ?: "system"
                val (ok, message) = deviceManager.openSettingsScreen(section)
                result.put("success", ok)
                result.put("message", message)
            }
            "openNotifications" -> {
                val (ok, message) = deviceManager.openNotificationsShade()
                result.put("success", ok)
                result.put("message", message)
            }
            "getDeviceInfo" -> {
                result.put("info", deviceManager.getDeviceInfo())
            }
            "getBatteryStatus" -> {
                val status = deviceManager.getBatteryStatus()
                val level = status.optInt("level", -1)
                result.put("success", level >= 0)
                result.put("status", status)
                result.put(
                    "message",
                    if (level >= 0) {
                        "Battery is at $level%${if (status.optBoolean("isCharging", false)) " (charging)" else ""}"
                    } else {
                        "Unable to read battery level on this device."
                    }
                )
            }
            "getNetworkStatus" -> {
                result.put("status", deviceManager.getNetworkStatus())
            }
            "readClipboard" -> {
                result.put("text", deviceManager.readClipboard())
            }
            "writeClipboard" -> {
                val text = args.getString("text") ?: ""
                result.put("success", deviceManager.writeClipboard(text))
            }
            else -> {
                throw Exception("Function '$name' not recognized by NEC Android dispatcher")
            }
        }
        return result
    }
}
