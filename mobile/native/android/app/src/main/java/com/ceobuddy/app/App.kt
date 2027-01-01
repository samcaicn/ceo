package com.ceobuddy.app

import android.app.Application
import android.content.Context
import android.util.Log
import com.ceobuddy.app.data.MobileRepository
import java.io.File

/**
 * 进程级单例：持有仓库（OkHttp + 会话存储 + 设备身份）。界面层不直接触碰网络细节。
 */
class App : Application() {

    val repository: MobileRepository by lazy { MobileRepository(this) }

    override fun onCreate() {
        super.onCreate()
        instance = this
        if (BuildConfig.CRASH_CAPTURE) installCrashCapture()
    }

    /**
     * 诊断产物专用（BuildConfig.CRASH_CAPTURE）：把未捕获异常的完整堆栈落到私有 prefs +
     * 外部文件目录，下次启动时由 MainActivity 弹窗展示，便于真机取证。正式包关闭。
     */
    private fun installCrashCapture() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                val trace = Log.getStackTraceString(error)
                getSharedPreferences("ceobuddy_state", Context.MODE_PRIVATE)
                    .edit().putString("last_crash", trace).apply()
                getExternalFilesDir(null)?.let { dir ->
                    File(dir, "ceobuddy-crash.txt").writeText(trace)
                }
            }
            previous?.uncaughtException(thread, error)
        }
    }

    companion object {
        @Volatile
        private var instance: App? = null

        fun get(): App = requireNotNull(instance) { "App 尚未初始化" }
    }
}
