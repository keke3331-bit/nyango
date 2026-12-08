package jp.nyango.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/** 画面を消しても聞き取りを続けるための録音サービス（通知に常駐） */
class ListenService : Service() {
    companion object {
        const val ACTION_STOP = "jp.nyango.app.STOP"
        const val CH_LISTEN = "listen"
        const val CH_CAT = "cat"
        const val SAMPLE_RATE = 16000
        const val CHUNK = 2048 // 128ms

        fun ensureChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CH_LISTEN, "聞き取り中", NotificationManager.IMPORTANCE_LOW))
            nm.createNotificationChannel(NotificationChannel(CH_CAT, "猫の鳴き声", NotificationManager.IMPORTANCE_HIGH))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var worker: Thread? = null
    @Volatile private var loop = false
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopListening("notification")
            return START_NOT_STICKY
        }
        if (loop) return START_NOT_STICKY
        ensureChannels(this)
        val type = if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        try {
            ServiceCompat.startForeground(this, 1, buildNotification(), type)
        } catch (e: Exception) {
            notifyStopped("foreground")
            stopSelf()
            return START_NOT_STICKY
        }
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nyango:listen").apply { acquire() }
        startRecording()
        return START_NOT_STICKY
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, ListenService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CH_LISTEN)
            .setSmallIcon(R.drawable.ic_stat_cat)
            .setContentTitle("にゃん語ほんやく")
            .setContentText("鳴き声を聞き取っています")
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(0, "停止", stop)
            .build()
    }

    @Suppress("MissingPermission")
    private fun startRecording() {
        val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, CHUNK * 2 * 4)
            )
        } catch (e: Exception) { null }
        if (rec == null || rec.state != AudioRecord.STATE_INITIALIZED) {
            rec?.release()
            stopListening("mic")
            return
        }
        loop = true
        AudioBus.running = true
        worker = Thread {
            val buf = ShortArray(CHUNK)
            val bytes = ByteArray(CHUNK * 2)
            rec.startRecording()
            while (loop) {
                var filled = 0
                while (loop && filled < CHUNK) {
                    val n = rec.read(buf, filled, CHUNK - filled)
                    if (n < 0) { loop = false; break }
                    filled += n
                }
                if (filled < CHUNK) break
                for (i in 0 until CHUNK) {
                    val v = buf[i].toInt()
                    bytes[2 * i] = (v and 0xff).toByte()
                    bytes[2 * i + 1] = ((v shr 8) and 0xff).toByte()
                }
                val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                main.post { AudioBus.onChunk?.invoke(b64) }
            }
            try { rec.stop() } catch (_: Exception) {}
            rec.release()
        }.apply { name = "nyango-audio"; start() }
    }

    private fun stopListening(reason: String) {
        loop = false
        worker?.join(500)
        worker = null
        AudioBus.running = false
        notifyStopped(reason)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun notifyStopped(reason: String) {
        main.post { AudioBus.onStopped?.invoke(reason) }
    }

    override fun onDestroy() {
        loop = false
        worker?.join(500)
        AudioBus.running = false
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }
}
