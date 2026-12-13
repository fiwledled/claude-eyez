import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseSubtitle } from '../src/media/study.js';
import { cuesToTranscript, formatTimestamp, parseSubtitles } from '../src/media/subtitles.js';
import { detectPlatform } from '../src/media/urls.js';

const YOUTUBE_AUTO_VTT = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.000 align:start position:0%
hello<00:00:00.500><c> everyone</c><00:00:01.000><c> and</c>

00:00:02.000 --> 00:00:02.010 align:start position:0%
hello everyone and

00:00:02.010 --> 00:00:04.000 align:start position:0%
hello everyone and
welcome<00:00:02.500><c> to</c><00:00:03.000><c> the</c><00:00:03.500><c> show</c>

00:00:35.000 --> 00:00:37.000
today we talk about &amp; test things
`;

test('parseSubtitles + cuesToTranscript drop rolling duplicates and add timestamps', () => {
  const cues = parseSubtitles(YOUTUBE_AUTO_VTT);
  assert.equal(cues.length, 4);
  const transcript = cuesToTranscript(cues, { timestamps: true });
  assert.equal(transcript, '[00:00] hello everyone and welcome to the show\n\n[00:35] today we talk about & test things');
});

test('parseSubtitles handles SRT comma timestamps', () => {
  const srt = '1\n00:01:02,500 --> 00:01:04,000\nOlá mundo\n\n2\n01:00:00,000 --> 01:00:01,000\n<i>fim</i>\n';
  const cues = parseSubtitles(srt);
  assert.deepEqual(cues, [
    { start: 62.5, text: 'Olá mundo' },
    { start: 3600, text: 'fim' },
  ]);
  assert.equal(formatTimestamp(3725), '1:02:05');
});

test('detectPlatform accepts only YouTube, Instagram and TikTok', () => {
  assert.equal(detectPlatform('https://youtu.be/abc').platform, 'youtube');
  assert.equal(detectPlatform('https://www.youtube.com/watch?v=abc').platform, 'youtube');
  assert.equal(detectPlatform('https://www.instagram.com/reel/xyz/').platform, 'instagram');
  assert.equal(detectPlatform('https://vm.tiktok.com/ZM123/').platform, 'tiktok');
  assert.throws(() => detectPlatform('https://evil.com/youtube.com'));
  assert.throws(() => detectPlatform('https://youtube.com.evil.com/x'));
  assert.throws(() => detectPlatform('file:///etc/passwd'));
});

test('chooseSubtitle prefers manual subs, then original-language auto captions', () => {
  assert.deepEqual(chooseSubtitle({ subtitles: { 'pt-BR': [] }, automatic_captions: { en: [] } }, 'pt'), { key: 'pt-BR', auto: false });
  assert.deepEqual(chooseSubtitle({ language: 'en', automatic_captions: { 'en-orig': [], en: [], pt: [] } }, 'pt'), { key: 'en-orig', auto: true });
  assert.deepEqual(chooseSubtitle({ automatic_captions: { es: [], pt: [] } }, 'pt'), { key: 'pt', auto: true });
  assert.equal(chooseSubtitle({}, 'pt'), null);
});

test('subtitle cue tags are fully removed, including nested ones', () => {
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<00:00:01.000><c> word</c> <scr<script>ipt>x</script> <i>end</i>\n';
  const text = parseSubtitles(vtt).map((c) => c.text).join(' ');
  assert.ok(text.includes('word'), text);
  assert.ok(text.includes('end'), text);
  assert.ok(!text.includes('<'), text);
});
