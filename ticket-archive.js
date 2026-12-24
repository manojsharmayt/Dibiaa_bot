'use strict';
// Helpers that make a closed ticket safe to delete: the whole conversation is read,
// and every attachment is copied to a channel that outlives the ticket channel.
const { gzipSync } = require('node:zlib');
const { AttachmentBuilder } = require('discord.js');

const MB = 1024 * 1024;
const MAX_TICKET_MESSAGES = 20000;

function uploadLimit(guild) {
  const tier = Number(guild?.premiumTier || 0);
  return (tier >= 3 ? 100 : tier === 2 ? 50 : 10) * MB;
}

const oldestFirst = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

/** Newest-to-oldest paging, returned oldest first. `complete` is false when a limit stopped the read. */
async function collectMessages(channel, { max = MAX_TICKET_MESSAGES, timeBudgetMs = Infinity } = {}) {
  const collected = [];
  const startedAt = Date.now();
  let before, complete = false;
  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    collected.push(...batch.values());
    if (batch.size < 100) { complete = true; break; }
    if (collected.length >= max || Date.now() - startedAt > timeBudgetMs) break;
    before = batch.last().id;
  }
  return { messages: collected.sort(oldestFirst), complete };
}

/** Messages posted after `after` (used to catch replies sent while files were being copied). */
async function collectMessagesAfter(channel, after) {
  const collected = [];
  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, after });
    if (!batch.size) break;
    const sorted = [...batch.values()].sort(oldestFirst);
    collected.push(...sorted);
    after = sorted[sorted.length - 1].id;
    if (batch.size < 100) break;
  }
  return collected;
}

const sqlTime = date => date.toISOString().slice(0, 19).replace('T', ' ');

function serializeMessage(m, copiedUrls = new Map()) {
  return {
    id: m.id, author_id: m.author.id, author_name: m.member?.displayName || m.author.globalName || m.author.username,
    author_avatar_url: m.author.displayAvatarURL({ size: 128 }), content: m.content || '',
    type: String(m.type), is_bot: m.author.bot,
    created_at: sqlTime(m.createdAt), edited_at: m.editedAt ? sqlTime(m.editedAt) : null,
    attachments: [...m.attachments.values()].map(a => ({
      id: a.id, name: a.name, content_type: a.contentType, size: a.size, url: copiedUrls.get(a.id) || a.url
    })),
    embeds: m.embeds.map(embed => embed.toJSON()), components: m.components.map(row => row.toJSON()),
    mentions: {
      users: Object.fromEntries([...m.mentions.users.values()].map(u => [u.id, u.globalName || u.username])),
      roles: Object.fromEntries([...m.mentions.roles.values()].map(r => [r.id, r.name])),
      channels: Object.fromEntries([...m.mentions.channels.values()].map(c => [c.id, c.name]))
    }
  };
}

async function download(attachment, limit) {
  if (Number(attachment.size || 0) > limit) throw new Error('larger than the bot upload limit');
  const response = await fetch(attachment.url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`download returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (attachment.size && bytes.length !== Number(attachment.size)) throw new Error('download was incomplete');
  return bytes;
}

/**
 * Re-upload attachments to `destination`. Fills `copiedUrls` (attachment id -> new URL).
 * Returns the attachments that could not be copied, each with a reason.
 */
async function copyAttachments({ messages, destination, guild, label, copiedUrls }) {
  const pending = messages.flatMap(m => [...m.attachments.values()]).filter(a => !copiedUrls.has(a.id));
  const failed = [];
  if (!pending.length) return failed;
  if (!destination) return pending.map(a => ({ name: a.name, reason: 'no transcript channel is available' }));
  const limit = uploadLimit(guild);

  const upload = async batch => {
    const sent = await destination.send({
      content: `📎 Saved files from **#${label}**`,
      files: batch.map(item => new AttachmentBuilder(item.bytes, { name: item.attachment.name || 'attachment' })),
      allowedMentions: { parse: [] }
    });
    const uploaded = [...sent.attachments.values()];
    if (uploaded.length !== batch.length || uploaded.some((file, i) => Number(file.size) !== batch[i].bytes.length)) {
      throw new Error('Discord did not confirm every file');
    }
    uploaded.forEach((file, i) => copiedUrls.set(batch[i].attachment.id, file.url));
  };
  const flush = async batch => {
    if (!batch.length) return;
    try { await upload(batch); } catch (batchError) {
      // One bad file must not lose the others in its batch.
      for (const item of batch) {
        try {
          if (batch.length === 1) throw batchError;
          await upload([item]);
        } catch (error) { failed.push({ name: item.attachment.name, reason: error.message }); }
      }
    }
  };

  let batch = [], batchBytes = 0;
  for (const attachment of pending) {
    let bytes;
    try { bytes = await download(attachment, limit); } catch (error) {
      failed.push({ name: attachment.name, reason: error.message });
      continue;
    }
    if (batch.length === 10 || batchBytes + bytes.length > limit) { await flush(batch); batch = []; batchBytes = 0; }
    batch.push({ attachment, bytes }); batchBytes += bytes.length;
  }
  await flush(batch);
  return failed;
}

/** Attach text as is, or gzipped when it would not fit in one Discord upload. */
function textFile(text, name, guild) {
  const bytes = Buffer.from(text, 'utf8');
  return bytes.length < uploadLimit(guild) / 2 - MB
    ? new AttachmentBuilder(bytes, { name })
    : new AttachmentBuilder(gzipSync(bytes), { name: `${name}.gz` });
}

module.exports = { collectMessages, collectMessagesAfter, serializeMessage, copyAttachments, textFile, uploadLimit };
