package com.getinfinitary.app

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneConversation
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneCard
import kotlinx.serialization.json.JsonPrimitive

/**
 * Cards, the phone's form of the desktop's card list (Ctrl+Shift+U, `CardList.tsx`): the cards on Home's stack in the
 * computer's own order, then a folded section of the cards put aside, newest first,
 * closed until pressed. Each row shows its kind, title, task's key and when the card arrived. A row opens its card on
 * Home; a put-aside row first brings the card back, on the phone at once and on every computer, as a Tasks row does.
 * The project focus narrows both parts as it narrows Home. A card a panel puts on Home is not listed.
 */
@Composable
fun CardsPane(session: PhoneSession, focus: ProjectFocus, modifier: Modifier) {
    val cards by session.cards.collectAsState()
    val board by session.taskBoard.collectAsState()
    // Changes go off the moment the computer leaves reach, so a put-aside row cannot be brought back then.
    val changesOff by session.changesOff.collectAsState()
    var asideOpen by rememberSaveable { mutableStateOf(false) }
    val whole = PhoneConversation.cardList(cards)
    CardsContent(
        PhoneConversation.CardList(focus.cards(whole.waiting), focus.cards(whole.aside)), asideOpen, { asideOpen = !asideOpen },
        taskKey = { card -> card.taskId?.let { id -> board?.tasks?.firstOrNull { it.id == id }?.key?.ifEmpty { null } } },
        open = { id -> focus.letThrough(id); session.show(id) },
        // The press turns a compact window to Home, which ends this pane, so the request runs on the session's own scope.
        bringBack = { id ->
            val why = changesOff
            if (why != null) session.say(why)
            else { session.launch { attempt { bringBack(id) } }; focus.letThrough(id); session.show(id) }
        },
        modifier,
    )
}

/** The pane's drawing, apart from the session so a picture can show it. */
@Composable
internal fun CardsContent(
    list: PhoneConversation.CardList,
    asideOpen: Boolean,
    toggleAside: () -> Unit,
    taskKey: (PhoneCard) -> String?,
    open: (String) -> Unit,
    bringBack: (String) -> Unit,
    modifier: Modifier,
) {
    val palette = LocalPalette.current
    @Composable
    fun row(card: PhoneCard, press: (String) -> Unit) {
        Tile(card.id, card.title, PhoneConversation.presentation(card), taskKey(card), press)
        (card.value["createdAt"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.let {
            Text(ConversationTime.whenAt(it), style = PhoneFonts.caption, color = palette.muted)
        }
    }
    Column(
        modifier.verticalScroll(rememberScrollState())
            .padding(horizontal = PhoneTheme.space5, vertical = PhoneTheme.space4).testTag("cards-pane"),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
    ) {
        Text(PhoneMessages.`uiCardListTitle`().uppercase(), style = PhoneFonts.micro, color = palette.muted,
            modifier = Modifier.semantics { heading() }.testTag("cards-title"))
        if (list.waiting.isEmpty() && list.aside.isEmpty()) {
            Text(PhoneMessages.`shellConversationNoCards`(), style = PhoneFonts.callout, color = palette.muted, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = PhoneTheme.space5).testTag("cards-empty"))
        }
        for (card in list.waiting) row(card, open)
        if (list.aside.isNotEmpty()) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button, onClick = toggleAside).testTag("cards-aside-fold"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
            ) {
                Icon(if (asideOpen) PhoneIcons.chevronDown else PhoneIcons.chevronRight, contentDescription = null, tint = palette.muted,
                    modifier = Modifier.size(14.dp))
                Text(PhoneMessages.`uiCardListAside`(`count` = list.aside.size), style = PhoneFonts.caption, color = palette.muted)
            }
            if (asideOpen) for (card in list.aside) row(card, bringBack)
        }
    }
}
