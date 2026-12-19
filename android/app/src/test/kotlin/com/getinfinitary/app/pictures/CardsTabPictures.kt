package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.getinfinitary.app.CardsContent
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneConversation
import kotlinx.serialization.json.Json

private fun card(id: String, title: String, createdAt: Long, actions: Boolean, aside: Boolean): PhoneCard = PhoneCard.read(Json.parseToJsonElement(
    """{"id":"$id","title":"$title","author":"firstmate","body":"<p>$title</p>","createdAt":$createdAt,
        "actions":${if (actions) """[{"id":"yes","label":"Yes"}]""" else "[]"}${if (aside) ""","minimized":true""" else ""}}""",
))

private val PICTURED_CARDS: PhoneConversation.CardList by lazy {
    PhoneConversation.cardList(listOf(
        card("c-chart", "Which chart reads best?", 1_764_600_400_000, actions = true, aside = false),
        card("c-reminders", "Your reminders", 1_764_600_300_000, actions = false, aside = false),
        card("c-boiler", "Send the repair request?", 1_764_600_200_000, actions = true, aside = true),
        card("c-gauge", "The gauge reads low", 1_764_600_100_000, actions = false, aside = true),
        card("c-plan", "Approve the backlog panel plan", 1_764_600_000_000, actions = true, aside = true),
    ))
}

private val PICTURED_KEYS = mapOf("c-chart" to "INF-12", "c-boiler" to "INF-42")

/** The Cards tab with its put-aside section open: two waiting cards, a decision and a note, over three put aside. */
@Composable
fun CardsTabPicture() = PhoneLook {
    CardsContent(PICTURED_CARDS, asideOpen = true, toggleAside = {}, taskKey = { PICTURED_KEYS[it.id] }, open = {}, bringBack = {},
        Modifier.fillMaxSize().background(LocalPalette.current.background))
}

/** The same tab as it opens: the put-aside section folded, showing only its count. */
@Composable
fun CardsTabFoldedPicture() = PhoneLook {
    CardsContent(PICTURED_CARDS, asideOpen = false, toggleAside = {}, taskKey = { PICTURED_KEYS[it.id] }, open = {}, bringBack = {},
        Modifier.fillMaxSize().background(LocalPalette.current.background))
}
