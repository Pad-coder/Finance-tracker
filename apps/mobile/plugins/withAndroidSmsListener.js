const fs = require("node:fs");
const path = require("node:path");
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("@expo/config-plugins");

function smsBroadcastReceiverKotlin(pkg) {
  return `package ${pkg}.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

class SmsBroadcastReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (Telephony.Sms.Intents.SMS_RECEIVED_ACTION != intent.action) {
      return
    }
    val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
    if (messages.isNullOrEmpty()) {
      return
    }

    // Reassemble multi-part SMS strictly in RAM; never log or persist raw SMS text.
    val grouped = linkedMapOf<String, Pair<Long, StringBuilder>>()
    for (sms in messages) {
      val sender = sms.displayOriginatingAddress?.trim().orEmpty()
      val bodyPart = sms.messageBody ?: ""
      val timestamp = if (sms.timestampMillis > 0L) sms.timestampMillis else System.currentTimeMillis()
      val existing = grouped[sender]
      if (existing == null) {
        grouped[sender] = Pair(timestamp, StringBuilder(bodyPart))
      } else {
        existing.second.append(bodyPart)
      }
    }

    for ((sender, payload) in grouped) {
      RupeeLedgerSmsModule.emitLiveSms(sender, payload.second.toString(), payload.first)
    }
  }
}
`;
}

function smsModuleKotlin(pkg) {
  return `package ${pkg}.sms

import android.Manifest
import android.content.pm.PackageManager
import android.provider.Telephony
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener

class RupeeLedgerSmsModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), PermissionListener {

  private var pendingPermissionPromise: Promise? = null

  init {
    activeContext = reactContext
  }

  override fun getName(): String = "RupeeLedgerSmsModule"

  @ReactMethod
  fun getVariantEnabled(promise: Promise) {
    promise.resolve(true)
  }

  @ReactMethod
  fun checkPermissions(promise: Promise) {
    val receiveGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.RECEIVE_SMS,
    ) == PackageManager.PERMISSION_GRANTED
    val readGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.READ_SMS,
    ) == PackageManager.PERMISSION_GRANTED

    val map = Arguments.createMap()
    map.putBoolean("receiveSms", receiveGranted)
    map.putBoolean("readSms", readGranted)
    map.putBoolean("granted", receiveGranted && readGranted)
    promise.resolve(map)
  }

  @ReactMethod
  fun requestSmsPermissions(promise: Promise) {
    val receiveGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.RECEIVE_SMS,
    ) == PackageManager.PERMISSION_GRANTED
    val readGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.READ_SMS,
    ) == PackageManager.PERMISSION_GRANTED

    if (receiveGranted && readGranted) {
      val map = Arguments.createMap()
      map.putBoolean("receiveSms", true)
      map.putBoolean("readSms", true)
      map.putBoolean("granted", true)
      promise.resolve(map)
      return
    }

    val activity = reactContext.currentActivity
    if (activity !is PermissionAwareActivity) {
      promise.reject("NO_ACTIVITY", "Unable to request SMS permissions without an active UI screen.")
      return
    }

    pendingPermissionPromise = promise
    activity.requestPermissions(
      arrayOf(Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS),
      SMS_PERMISSION_REQUEST_CODE,
      this,
    )
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<String>,
    grantResults: IntArray,
  ): Boolean {
    if (requestCode != SMS_PERMISSION_REQUEST_CODE) {
      return false
    }
    val promise = pendingPermissionPromise ?: return false
    pendingPermissionPromise = null

    val receiveGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.RECEIVE_SMS,
    ) == PackageManager.PERMISSION_GRANTED
    val readGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.READ_SMS,
    ) == PackageManager.PERMISSION_GRANTED

    val map = Arguments.createMap()
    map.putBoolean("receiveSms", receiveGranted)
    map.putBoolean("readSms", readGranted)
    map.putBoolean("granted", receiveGranted && readGranted)
    promise.resolve(map)
    return true
  }

  @ReactMethod
  fun readRecentInboxSms(sinceMs: Double, limit: Int, promise: Promise) {
    val readGranted = ContextCompat.checkSelfPermission(
      reactContext,
      Manifest.permission.READ_SMS,
    ) == PackageManager.PERMISSION_GRANTED

    if (!readGranted) {
      promise.reject("PERMISSION_DENIED", "READ_SMS permission is not granted.")
      return
    }

    try {
      val safeLimit = limit.coerceIn(1, 200)
      val results = Arguments.createArray()
      val projection = arrayOf(
        Telephony.Sms.Inbox.ADDRESS,
        Telephony.Sms.Inbox.BODY,
        Telephony.Sms.Inbox.DATE,
      )
      val selection = if (sinceMs > 0) "\${Telephony.Sms.Inbox.DATE} > ?" else null
      val selectionArgs = if (sinceMs > 0) arrayOf(sinceMs.toLong().toString()) else null

      reactContext.contentResolver.query(
        Telephony.Sms.Inbox.CONTENT_URI,
        projection,
        selection,
        selectionArgs,
        "\${Telephony.Sms.Inbox.DATE} DESC",
      )?.use { cursor ->
        val addressIdx = cursor.getColumnIndex(Telephony.Sms.Inbox.ADDRESS)
        val bodyIdx = cursor.getColumnIndex(Telephony.Sms.Inbox.BODY)
        val dateIdx = cursor.getColumnIndex(Telephony.Sms.Inbox.DATE)

        var count = 0
        while (cursor.moveToNext() && count < safeLimit) {
          val address = if (addressIdx >= 0) cursor.getString(addressIdx) ?: "" else ""
          val body = if (bodyIdx >= 0) cursor.getString(bodyIdx) ?: "" else ""
          val ts = if (dateIdx >= 0) cursor.getLong(dateIdx) else System.currentTimeMillis()
          val row = Arguments.createMap()
          row.putString("senderId", address)
          row.putString("body", body)
          row.putDouble("receivedAtMs", ts.toDouble())
          results.pushMap(row)
          count += 1
        }
      }

      promise.resolve(results)
    } catch (ex: SecurityException) {
      promise.reject("PERMISSION_REVOKED", ex.message)
    } catch (ex: Exception) {
      promise.reject("SMS_READ_FAILED", ex.message)
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by React Native NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by React Native NativeEventEmitter
  }

  companion object {
    private const val SMS_PERMISSION_REQUEST_CODE = 51042
    @Volatile
    private var activeContext: ReactApplicationContext? = null

    fun emitLiveSms(senderId: String, body: String, receivedAtMs: Long) {
      val ctx = activeContext ?: return
      if (!ctx.hasActiveReactInstance()) return
      val map = Arguments.createMap()
      map.putString("senderId", senderId)
      map.putString("body", body)
      map.putDouble("receivedAtMs", receivedAtMs.toDouble())
      ctx
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("RupeeLedgerSmsReceived", map)
    }
  }
}
`;
}

function smsPackageKotlin(pkg) {
  return `package ${pkg}.sms

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class RupeeLedgerSmsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(RupeeLedgerSmsModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;
}

/**
 * Expo Config Plugin enabling native Android SMS detection ONLY when APP_VARIANT=sideload.
 * Play Store builds completely omit RECEIVE_SMS / READ_SMS permissions and receivers.
 */
module.exports = function withAndroidSmsListener(config) {
  if (process.env.APP_VARIANT !== "sideload") {
    return config;
  }

  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;

    manifest["uses-permission"] = manifest["uses-permission"] || [];
    for (const perm of [
      "android.permission.RECEIVE_SMS",
      "android.permission.READ_SMS",
    ]) {
      const exists = manifest["uses-permission"].some((p) => p.$["android:name"] === perm);
      if (!exists) {
        manifest["uses-permission"].push({ $: { "android:name": perm } });
      }
    }

    manifest["uses-feature"] = manifest["uses-feature"] || [];
    const telephonyFeature = "android.hardware.telephony";
    if (!manifest["uses-feature"].some((f) => f.$["android:name"] === telephonyFeature)) {
      manifest["uses-feature"].push({
        $: { "android:name": telephonyFeature, "android:required": "false" },
      });
    }

    const application = manifest.application?.[0];
    if (application) {
      application.receiver = application.receiver || [];
      const receiverName = ".sms.SmsBroadcastReceiver";
      if (!application.receiver.some((r) => r.$["android:name"] === receiverName)) {
        application.receiver.push({
          $: {
            "android:name": receiverName,
            "android:enabled": "true",
            "android:exported": "true",
            "android:permission": "android.permission.BROADCAST_SMS",
          },
          "intent-filter": [
            {
              $: { "android:priority": "999" },
              action: [{ $: { "android:name": "android.provider.Telephony.SMS_RECEIVED" } }],
            },
          ],
        });
      }
    }

    return mod;
  });

  config = withMainApplication(config, (mod) => {
    const pkg = config.android?.package || "com.rupeeledger.app.sideload";
    let src = mod.modResults.contents;

    const importStmt = `import ${pkg}.sms.RupeeLedgerSmsPackage`;
    if (!src.includes(importStmt)) {
      src = src.replace(/(package\s+[^\r\n]+\r?\n)/, `$1\n${importStmt}\n`);
    }

    if (!src.includes("RupeeLedgerSmsPackage()")) {
      // Kotlin PackageList template: PackageList(this).packages.apply { add(...) }
      if (src.includes("PackageList(this).packages.apply")) {
        src = src.replace(
          /(PackageList\(this\)\.packages\.apply\s*\{)/,
          `$1\n              add(RupeeLedgerSmsPackage())`,
        );
      } else if (src.includes("return packages")) {
        src = src.replace("return packages", "packages.add(RupeeLedgerSmsPackage())\n      return packages");
      }
    }

    mod.modResults.contents = src;
    return mod;
  });

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const pkg = config.android?.package || "com.rupeeledger.app.sideload";
      const pkgDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        ...pkg.split("."),
        "sms",
      );
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "SmsBroadcastReceiver.kt"), smsBroadcastReceiverKotlin(pkg));
      fs.writeFileSync(path.join(pkgDir, "RupeeLedgerSmsModule.kt"), smsModuleKotlin(pkg));
      fs.writeFileSync(path.join(pkgDir, "RupeeLedgerSmsPackage.kt"), smsPackageKotlin(pkg));
      return mod;
    },
  ]);

  return config;
};
