package com.ceobuddy.app.ui.detail

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.MediaController
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import coil.load
import com.ceobuddy.app.App
import com.ceobuddy.app.MainActivity
import com.ceobuddy.app.R
import com.ceobuddy.app.data.Capability
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.databinding.ActivityDetailBinding
import com.google.android.material.chip.Chip
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 能力详情：素材、要点、边界、对话式演示、开通/关闭（乐观更新，失败回滚并提示）。
 */
class DetailActivity : AppCompatActivity() {

    private lateinit var binding: ActivityDetailBinding
    private val repo by lazy { App.get().repository }
    private var current: Capability? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityDetailBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.back.setOnClickListener { finish() }
        binding.enableButton.setOnClickListener { toggleCapability() }
        binding.chatButton.setOnClickListener {
            current?.let { MainActivity.openChat(this, it.id) }
        }

        val id = intent.getStringExtra(EXTRA_CAPABILITY_ID)
        if (id.isNullOrBlank()) {
            showMissing()
            return
        }
        load(id)
    }

    private fun load(id: String) {
        lifecycleScope.launch {
            val payload = runCatching { repo.bootstrap().payload }.getOrNull()
            val item = payload?.capabilities?.firstOrNull { it.id == id }
            if (item == null) {
                showMissing()
                return@launch
            }
            current = item
            repo.pushRecent(item.id, item.name)
            bind(item)
        }
    }

    private fun bind(item: Capability) {
        val context = this
        binding.name.text = item.name
        binding.description.text = item.description

        val cover = item.mediaJson?.cover
        binding.cover.setBackgroundColor(getColor(R.color.hero_bottom))
        if (!cover.isNullOrBlank()) {
            binding.cover.load(cover) { crossfade(true) }
        }

        val video = item.mediaJson?.demoVideo
        if (!video.isNullOrBlank()) {
            binding.demoVideo.isVisible = true
            binding.demoVideo.setVideoURI(Uri.parse(video))
            binding.demoVideo.setMediaController(MediaController(context).apply {
                setAnchorView(binding.demoVideo)
            })
            binding.demoVideo.start()
        } else {
            binding.demoVideo.isVisible = false
        }

        binding.highlights.removeAllViews()
        item.mediaJson?.highlights?.take(4)?.forEach { text ->
            val chip = Chip(context).apply {
                this.text = text
                isCheckable = false
                isClickable = false
                setChipBackgroundColorResource(R.color.chip_bg)
                setTextColor(getColor(R.color.text_secondary))
                textSize = 11f
            }
            binding.highlights.addView(chip)
        }

        val boundary = item.mediaJson?.boundary
        binding.boundary.isVisible = !boundary.isNullOrBlank()
        binding.boundary.text = boundary?.let { getString(R.string.boundary_label) + "：" + it }.orEmpty()

        val script = item.mediaJson?.demoScript
        binding.demoTitle.isVisible = script != null
        binding.demoQuestion.isVisible = script != null && script.question.isNotBlank()
        binding.demoAnswer.isVisible = script != null && script.answer.isNotBlank()
        binding.demoQuestion.text = script?.question.orEmpty()
        binding.demoAnswer.text = script?.answer.orEmpty()

        val card = script?.resultCard
        binding.resultCard.isVisible = card != null
        binding.resultTitle.text = card?.title.orEmpty()
        binding.resultDetail.text = card?.detail.orEmpty()

        bindEnabledState(item)
    }

    private fun bindEnabledState(item: Capability) {
        binding.enableButton.text = getString(
            if (item.enabled) R.string.action_disable else R.string.action_enable,
        )
    }

    private fun toggleCapability() {
        val item = current ?: return
        val target = !item.enabled
        // 乐观更新：先改界面，失败回滚并原样提示云端 message。
        current = item.copy(enabled = target)
        bindEnabledState(current!!)
        lifecycleScope.launch {
            when (val r = repo.setCapabilityEnabled(item.id, target)) {
                is MobileRepository.Outcome.Ok -> Unit
                is MobileRepository.Outcome.Err -> {
                    current = item
                    bindEnabledState(item)
                    Snackbar.make(binding.root, r.message, Snackbar.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun showMissing() {
        Snackbar.make(binding.root, R.string.detail_not_found, Snackbar.LENGTH_SHORT).show()
        binding.name.text = getString(R.string.detail_not_found)
    }

    companion object {
        private const val EXTRA_CAPABILITY_ID = "capability_id"

        fun start(context: Context, capabilityId: String) {
            context.startActivity(
                Intent(context, DetailActivity::class.java).putExtra(EXTRA_CAPABILITY_ID, capabilityId),
            )
        }
    }
}
