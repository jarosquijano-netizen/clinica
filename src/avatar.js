import * as did from '@d-id/client-sdk';

const panel = document.getElementById('avatarPanel');
if (!panel) throw new Error('D-ID practice panel is missing.');

const wrap = document.getElementById('modalWrap');
const stage = document.getElementById('avatarStage');
const video = document.getElementById('didAvatarVideo');
const status = document.getElementById('avatarStatus');
const transcript = document.getElementById('avatarTranscript');
const messageInput = document.getElementById('avatarMessage');
const sendButton = document.getElementById('sendAvatarMessage');
const connectButton = document.getElementById('connectAvatar');
const micButton = document.getElementById('avatarMicButton');
const disconnectButton = document.getElementById('disconnectAvatar');
let manager = null;
let liveStream = null;
let microphone = null;
let recognition = null;
let expressive = false;
let sending = false;

function setStatus(text, state = '') {
  status.textContent = text;
  status.dataset.state = state;
}

function addMessage(text, kind = 'assistant', id = '') {
  if (!text) return;
  let bubble = id ? transcript.querySelector('[data-message-id="' + CSS.escape(id) + '"]') : null;
  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = 'avatar-message ' + kind;
    if (id) bubble.dataset.messageId = id;
    transcript.append(bubble);
  }
  bubble.textContent = text;
  transcript.scrollTop = transcript.scrollHeight;
}

function updateTranscript(messages, type) {
  if (type !== 'answer' && type !== 'partial') return;
  const last = messages?.[messages.length - 1];
  if (!last?.content || last.role !== 'assistant') return;
  addMessage(last.content, 'assistant', last.id || 'latest-answer');
  setStatus(type === 'partial' ? 'The patient is speaking…' : 'The patient replied. Your turn.', type);
}

function scenarioPrompt() {
  const scenario = wrap.dataset.avatarScene || 'A patient is speaking with a doctor.';
  return [
    'We are starting a fictional clinical-English role-play. You are the simulated patient; I am the doctor.',
    'Scenario: ' + scenario,
    'Begin by describing your main concern in one short, natural sentence. Use simple English suitable for an A2–B1 learner, then answer the learner’s questions as the patient.',
    'Stay in character. Do not diagnose, recommend treatment, or give real medical advice. If asked for real medical guidance, say this is a language-practice simulation.'
  ].join(' ');
}

async function sendMessage(text) {
  const clean = String(text || '').trim();
  if (!manager || !clean || sending) return;
  sending = true;
  messageInput.value = '';
  addMessage(clean, 'user');
  sendButton.disabled = true;
  setStatus('Sending your reply…');
  try {
    await manager.chat(clean);
    setStatus('Your reply was sent. The patient is responding…');
  } catch (error) {
    setStatus(error?.message || 'Could not send that message. Please try again.', 'error');
  } finally {
    sending = false;
    sendButton.disabled = !manager || !messageInput.value.trim();
    messageInput.focus();
  }
}

async function startSpeechInput() {
  if (!manager) return;
  if (expressive) {
    try {
      if (microphone) {
        await manager.unpublishMicrophoneStream();
        microphone.getTracks().forEach(track => track.stop());
        microphone = null;
        micButton.textContent = 'Start live microphone';
        micButton.classList.remove('listening');
        setStatus('Microphone stopped. You can continue by voice or text.');
        return;
      }
      microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      await manager.publishMicrophoneStream(microphone);
      micButton.textContent = 'Stop microphone';
      micButton.classList.add('listening');
      setStatus('Microphone is live. Speak naturally to the patient.');
    } catch (error) {
      microphone?.getTracks().forEach(track => track.stop());
      microphone = null;
      setStatus(error?.message || 'Could not start the microphone. Check browser permission.', 'error');
    }
    return;
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    setStatus('This browser does not provide speech-to-text here. Type your reply instead.', 'error');
    return;
  }
  if (recognition) {
    recognition.stop();
    recognition = null;
    micButton.textContent = 'Speak your reply';
    micButton.classList.remove('listening');
    return;
  }
  recognition = new SpeechRecognition();
  recognition.lang = document.getElementById('voiceSelect')?.value || 'en-US';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.onresult = event => {
    const spoken = event.results?.[0]?.[0]?.transcript;
    if (spoken) void sendMessage(spoken);
  };
  recognition.onerror = event => setStatus(event.error === 'not-allowed' ? 'Microphone permission was denied. You can type your reply.' : 'Speech recognition stopped. You can type your reply.', 'error');
  recognition.onend = () => {
    recognition = null;
    micButton.textContent = 'Speak your reply';
    micButton.classList.remove('listening');
  };
  try {
    recognition.start();
    micButton.textContent = 'Listening… tap to stop';
    micButton.classList.add('listening');
    setStatus('Listening for your reply…');
  } catch (error) {
    recognition = null;
    setStatus(error?.message || 'Could not start speech recognition. Type your reply instead.', 'error');
  }
}

async function connectAvatar() {
  if (manager) return;
  connectButton.disabled = true;
  setStatus('Checking the D-ID connection…');
  try {
    const response = await fetch('/api/avatar/config', { cache: 'no-store' });
    const config = await response.json();
    if (!response.ok || !config.enabled) {
      setStatus('D-ID is not configured yet. Add D_ID_AGENT_ID and D_ID_CLIENT_KEY to the app environment, then reload.', 'error');
      return;
    }
    const candidate = await did.createAgentManager(config.agentId, {
      auth: { type: 'key', clientKey: config.clientKey },
      callbacks: {
        onSrcObjectReady(stream) {
          liveStream = stream;
          video.removeAttribute('src');
          video.srcObject = stream;
          stage.classList.add('connected');
          video.play().catch(() => {});
        },
        onConnectionStateChange(connectionState, reason) {
          if (connectionState === 'connected') setStatus('Connected to your fictional practice patient.');
          else if (connectionState === 'fail') setStatus(reason || 'The video connection failed.', 'error');
        },
        onNewMessage: updateTranscript,
        onVideoStateChange(state) {
          if (state === 'START') {
            stage.classList.add('speaking');
            video.removeAttribute('src');
            if (liveStream) video.srcObject = liveStream;
          }
          if (state === 'STOP') {
            stage.classList.remove('speaking');
            video.srcObject = null;
            const idleVideo = manager?.agent?.idle_video;
            if (idleVideo) video.src = idleVideo;
          }
        },
        onError(error) {
          setStatus(error?.message || 'The D-ID session reported a connection problem.', 'error');
        }
      }
    });
    manager = candidate;
    await manager.connect();
    expressive = manager.agent?.avatar?.type === 'expressive';
    messageInput.disabled = false;
    sendButton.disabled = true;
    connectButton.hidden = true;
    disconnectButton.hidden = false;
    micButton.hidden = false;
    micButton.disabled = false;
    micButton.textContent = expressive ? 'Start live microphone' : 'Speak your reply';
    addMessage('Scenario: ' + (wrap.dataset.avatarScene || 'Clinical English role-play'), 'system');
    setStatus(expressive ? 'Connected. Start the microphone when you are ready to speak.' : 'Connected. Type a reply, or use browser speech-to-text if available.');
    await manager.chat(scenarioPrompt());
  } catch (error) {
    await disconnectAvatar(false);
    setStatus(error?.message || 'Could not connect to D-ID. Check your agent and domain settings.', 'error');
  } finally {
    connectButton.disabled = false;
  }
}

async function disconnectAvatar(reset = true) {
  if (recognition) {
    recognition.onend = null;
    recognition.stop();
    recognition = null;
  }
  if (manager && microphone) {
    try { await manager.unpublishMicrophoneStream(); } catch {}
  }
  microphone?.getTracks().forEach(track => track.stop());
  microphone = null;
  const current = manager;
  manager = null;
  liveStream = null;
  expressive = false;
  if (current) {
    try { await current.disconnect(); } catch {}
  }
  video.pause();
  video.srcObject = null;
  video.removeAttribute('src');
  stage.classList.remove('connected', 'speaking');
  messageInput.value = '';
  messageInput.disabled = true;
  sendButton.disabled = true;
  connectButton.hidden = false;
  connectButton.disabled = false;
  disconnectButton.hidden = true;
  micButton.hidden = true;
  micButton.disabled = true;
  micButton.classList.remove('listening');
  micButton.textContent = 'Speak your reply';
  if (reset) {
    transcript.replaceChildren();
    setStatus('Connect when you’re ready. The AI role-play is for English practice only.');
  }
}

connectButton.addEventListener('click', () => void connectAvatar());
disconnectButton.addEventListener('click', () => void disconnectAvatar());
micButton.addEventListener('click', () => void startSpeechInput());
messageInput.addEventListener('input', () => { sendButton.disabled = !manager || !messageInput.value.trim() || sending; });
messageInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendMessage(messageInput.value); } });
sendButton.addEventListener('click', () => void sendMessage(messageInput.value));
document.getElementById('closeModal').addEventListener('click', () => void disconnectAvatar());
wrap.addEventListener('click', event => { if (event.target === wrap) void disconnectAvatar(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') void disconnectAvatar(); });
window.addEventListener('beforeunload', () => { void disconnectAvatar(false); });
window.addEventListener('lessonopened', () => {
  void disconnectAvatar();
  panel.open = false;
});
