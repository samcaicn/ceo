package com.ceobuddy.app.ui.chat

import android.view.Gravity
import android.view.LayoutInflater
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.recyclerview.widget.RecyclerView
import com.ceobuddy.app.R
import com.ceobuddy.app.data.SessionStore
import com.ceobuddy.app.databinding.ItemMessageBinding

/**
 * 本地对话气泡（会话端点接入后替换为云端消息，UI 结构不变）。
 */
class MessageAdapter : RecyclerView.Adapter<MessageAdapter.VH>() {

    private val items = mutableListOf<SessionStore.LocalMessage>()

    fun submit(messages: List<SessionStore.LocalMessage>) {
        items.clear()
        items.addAll(messages)
        notifyDataSetChanged()
    }

    inner class VH(val binding: ItemMessageBinding) : RecyclerView.ViewHolder(binding.root)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val binding = ItemMessageBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        return VH(binding)
    }

    override fun getItemCount(): Int = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        val bubble = holder.binding.bubble
        val context = bubble.context
        val user = item.role == SessionStore.Role.USER
        bubble.setBackgroundResource(if (user) R.drawable.bg_bubble_user else R.drawable.bg_bubble_ai)
        bubble.setTextColor(context.getColor(if (user) android.R.color.white else R.color.text_primary))
        bubble.text = item.text
        bubble.maxWidth = (context.resources.displayMetrics.density * 280).toInt()
        bubble.layoutParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
        ).apply {
            gravity = if (user) Gravity.END else Gravity.START
            topMargin = (context.resources.displayMetrics.density * 4).toInt()
        }
    }
}
