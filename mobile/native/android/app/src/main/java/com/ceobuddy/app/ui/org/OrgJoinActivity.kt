package com.ceobuddy.app.ui.org

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.data.Organization
import com.ceobuddy.app.databinding.ActivityOrgJoinBinding
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 创建 / 加入企业子页。
 *
 * 输入别人分享的 8 位邀请码走这里（分享码的输入场景收口于此，不在「我的」常驻）。
 * 新建企业不在此实现：组织机制以 ceoSaas 主数据为唯一事实源，App 只引导去对话里说「创建组织」。
 */
class OrgJoinActivity : AppCompatActivity() {

    private lateinit var binding: ActivityOrgJoinBinding
    private val repo by lazy { App.get().repository }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityOrgJoinBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.back.setOnClickListener { finish() }
        binding.orgJoinButton.setOnClickListener { join() }
    }

    private fun join() {
        val code = binding.orgCodeInput.text.toString().trim()
        if (code.length != 8) {
            showMessage(getString(R.string.org_join_hint))
            return
        }
        binding.orgJoinButton.isEnabled = false
        lifecycleScope.launch {
            when (val r = repo.joinOrganization(code)) {
                is MobileRepository.Outcome.Ok -> {
                    binding.orgCodeInput.setText("")
                    renderResult(r.value)
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
            if (isFinishing || isDestroyed) return@launch
            binding.orgJoinButton.isEnabled = true
        }
    }

    /** 如实展示云端回传的组织与状态：先入池后审批时明确写「审核中」，不谎报已加入。 */
    private fun renderResult(orgs: List<Organization>) {
        binding.orgResultMessage.visibility = android.view.View.VISIBLE
        val names = orgs.map { it.name }.filter { it.isNotBlank() }.joinToString("、")
        if (names.isBlank()) {
            binding.orgResultMessage.text = getString(R.string.mine_join_ok)
            return
        }
        val applying = orgs.any { it.status == "applying" || it.status == "pending" }
        binding.orgResultMessage.text = if (applying) {
            getString(R.string.org_join_success_applying, names)
        } else {
            getString(R.string.org_join_success, names)
        }
    }

    private fun showMessage(message: String) {
        Snackbar.make(binding.root, message, Snackbar.LENGTH_SHORT).show()
    }

    companion object {
        fun start(context: Context) {
            context.startActivity(Intent(context, OrgJoinActivity::class.java))
        }
    }
}
