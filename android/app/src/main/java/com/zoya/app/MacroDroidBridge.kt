package com.zoya.app

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import org.json.JSONObject

/**
 * Android Intent-based MacroDroid Automation Bridge for Zoya AI.
 * Dispatches broadcast intents matching:
 * Action: com.zoya.app.ACTION_MACRODROID_COMMAND
 * Extras:
 *   - command: String
 *   - action: String
 *   - target: String?
 *   - text: String?
 *   - value: String?
 */
class MacroDroidBridge(private val context: Context) {

    companion object {
        const val ACTION_MACRODROID_COMMAND = "com.zoya.app.ACTION_MACRODROID_COMMAND"
        const val MACRODROID_PACKAGE_NAME = "com.arlosoft.macrodroid"

        // Safe whitelist of permitted actions (no arbitrary shell/root/hidden actions)
        val SAFE_ACTIONS = setOf(
            "OPEN_APP",
            "OPEN_URL",
            "OPEN_SETTINGS",
            "SET_VOLUME",
            "SET_BRIGHTNESS",
            "PLAY_MEDIA",
            "PAUSE_MEDIA",
            "TOGGLE_FLASHLIGHT",
            "CREATE_REMINDER",
            "READ_NOTIFICATION_STATUS",
            "GET_BATTERY_STATUS"
        )
    }

    fun isInstalled(): Boolean {
        return try {
            context.packageManager.getPackageInfo(MACRODROID_PACKAGE_NAME, 0)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun hasBroadcastReceiver(): Boolean {
        return try {
            val testIntent = Intent(ACTION_MACRODROID_COMMAND)
            val receivers = context.packageManager.queryBroadcastReceivers(testIntent, 0)
            receivers.isNotEmpty()
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Checks if MacroDroid or a compatible broadcast receiver is available.
     */
    fun isAvailable(): Boolean {
        return isInstalled() || hasBroadcastReceiver()
    }

    /**
     * Detailed status for direct pairing UI in Zoya Settings.
     */
    fun getStatus(): JSONObject {
        val installed = isInstalled()
        val receiverReady = hasBroadcastReceiver()
        return JSONObject().apply {
            put("installed", installed)
            put("receiverReady", receiverReady)
            put("available", installed || receiverReady)
            put("packageName", MACRODROID_PACKAGE_NAME)
            put("action", ACTION_MACRODROID_COMMAND)
        }
    }

    /**
     * Opens MacroDroid directly for pairing, or opens its Play Store listing if not installed.
     */
    fun openMacroDroid(): JSONObject {
        val result = JSONObject()
        return try {
            val launchIntent = context.packageManager.getLaunchIntentForPackage(MACRODROID_PACKAGE_NAME)
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(launchIntent)
                result.put("success", true)
                result.put("opened", "app")
                result.put("message", "Opened MacroDroid app.")
            } else {
                val storeIntent = Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("https://play.google.com/store/apps/details?id=$MACRODROID_PACKAGE_NAME")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(storeIntent)
                result.put("success", true)
                result.put("opened", "store")
                result.put("message", "MacroDroid not installed — opened Play Store.")
            }
            result
        } catch (e: Exception) {
            result.put("success", false)
            result.put("opened", "none")
            result.put("message", "Could not open MacroDroid: ${e.message}")
            result
        }
    }

    /**
     * Sends a harmless ping broadcast so the user can confirm their MacroDroid trigger receives Zoya intents.
     */
    fun sendTestPing(): JSONObject {
        val result = JSONObject()
        return try {
            val intent = Intent(ACTION_MACRODROID_COMMAND).apply {
                putExtra("command", "PING_TEST")
                putExtra("action", "PING_TEST")
                putExtra("target", "NEC")
                putExtra("text", "NEC connected to MacroDroid")
                putExtra("value", "ok")
                putExtra("payload", "PING_TEST:NEC:ok:NEC connected to MacroDroid")
                addFlags(Intent.FLAG_INCLUDE_STOPPED_PACKAGES)
            }
            context.sendBroadcast(intent)
            result.put("success", true)
            result.put("action", "PING_TEST")
            result.put(
                "message",
                if (isAvailable()) {
                    "Test intent sent to MacroDroid ($ACTION_MACRODROID_COMMAND)."
                } else {
                    "Test broadcast sent, but MacroDroid was not detected on this phone."
                }
            )
            result
        } catch (e: Exception) {
            result.put("success", false)
            result.put("action", "PING_TEST")
            result.put("message", "Failed to send test intent: ${e.message}")
            result
        }
    }

    /**
     * Sends a structured safe automation broadcast intent.
     * MacroDroid listens via:
     *   Trigger -> Connectivity/Intent -> Broadcast Intent Received -> Action: com.zoya.app.ACTION_MACRODROID_COMMAND
     */
    fun executeCommand(
        action: String,
        target: String? = null,
        value: String? = null,
        text: String? = null
    ): JSONObject {
        val result = JSONObject()
        val normalizedAction = action.trim().uppercase()

        if (!SAFE_ACTIONS.contains(normalizedAction)) {
            result.put("success", false)
            result.put("action", normalizedAction)
            result.put("message", "Action '$normalizedAction' is not in the safe permitted actions whitelist.")
            return result
        }

        try {
            val intent = Intent(ACTION_MACRODROID_COMMAND).apply {
                putExtra("command", normalizedAction)
                putExtra("action", normalizedAction)
                target?.let { putExtra("target", it.trim()) }
                value?.let { putExtra("value", it.trim()) }
                text?.let { putExtra("text", it.trim()) }
                putExtra("payload", "$normalizedAction:${target ?: ""}:${value ?: ""}:${text ?: ""}")
                addFlags(Intent.FLAG_INCLUDE_STOPPED_PACKAGES)
            }

            context.sendBroadcast(intent)

            result.put("success", true)
            result.put("action", normalizedAction)
            result.put("message", "Dispatched $normalizedAction to MacroDroid bridge successfully.")
        } catch (e: Exception) {
            result.put("success", false)
            result.put("action", normalizedAction)
            result.put("message", "Failed to dispatch intent: ${e.message}")
        }

        return result
    }
}
