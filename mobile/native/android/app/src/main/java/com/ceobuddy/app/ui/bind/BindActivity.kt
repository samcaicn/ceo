package com.ceobuddy.app.ui.bind

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.databinding.ActivityBindBinding
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 账号绑定子页面：「我的」里的手机号绑定 + 微信一键登录都收在这里。
 * 成功后结束页面回到「我的」，由其 onResume 重新拉取身份状态。
 */
class BindActivity : AppCompatActivity() {

    private lateinit var binding: ActivityBindBinding
    private val repo by lazy { App.get().repository }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityBindBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.back.setOnClickListener { finish() }
        binding.bindButton.setOnClickListener { bindPhone() }
        binding.ssoButton.setOnClickListener { ssoLogin() }
        renderStatus()
    }

    override fun onResume() {
        super.onResume()
        renderStatus()
    }

    private fun renderStatus() {
        binding.identityStatus.text = if (repo.isLoggedIn) {
            MobileRepository.maskPhone(repo.boundPhone())
        } else {
            getString(R.string.guest)
        }
    }

    private fun bindPhone() {
        val phone = binding.phoneInput.text.toString().trim()
        val code = binding.codeInput.text.toString().trim()
        if (!PHONE_PATTERN.matches(phone) || code.length != 6) {
            showMessage("请输入 11 位手机号与 6 位验证码")
            return
        }
        lifecycleScope.launch {
            when (val r = repo.bind(phone, code)) {
                is MobileRepository.Outcome.Ok -> succeed("绑定成功")
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun ssoLogin() {
        // 云端按手机号归一身份（persons.phone）：没填手机号就无法完成一键登录。
        val phone = binding.phoneInput.text.toString().trim()
        if (!PHONE_PATTERN.matches(phone)) {
            showMessage("请先填写 11 位手机号，再一键登录")
            return
        }
        lifecycleScope.launch {
            when (val r = repo.sso("wechat", phone)) {
                is MobileRepository.Outcome.Ok -> succeed("登录成功")
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    /** 成功提示落定后收尾返回「我的」（稍作停留让用户看到结果）。 */
    private fun succeed(message: String) {
        showMessage(message)
        binding.phoneInput.text?.clear()
        binding.codeInput.text?.clear()
        binding.root.postDelayed({ if (!isFinishing) finish() }, 600)
    }

    private fun showMessage(message: String) {
        Snackbar.make(binding.root, message, Snackbar.LENGTH_SHORT).show()
    }

    companion object {
        private val PHONE_PATTERN = Regex("^1[3-9]\\d{9}$")

        fun start(context: Context) {
            context.startActivity(Intent(context, BindActivity::class.java))
        }
    }
}
