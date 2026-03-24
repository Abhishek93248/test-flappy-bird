import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

const GAME_WIDTH = 900
const GAME_HEIGHT = 460
const PLAYER_X = 180
const PLAYER_RADIUS = 16
const OBSTACLE_WIDTH = 56
const BASE_GAP_HEIGHT = 150
const BASE_OBSTACLE_SPEED = 240
const GRAVITY = 860
const MAX_HEALTH = 5
const SONG_DURATION_MS = 36000
const SONG_FILE = '/senorita.mp3'
const PITCH_HISTORY_SIZE = 5
const BEAT_INTERVAL_MS = 600

// Tone contour (not lyrics). Represents target melody motion over time.
const toneTrack = [
  { startMs: 0, endMs: 3000, midi: 64 },
  { startMs: 3000, endMs: 6000, midi: 66 },
  { startMs: 6000, endMs: 9000, midi: 68 },
  { startMs: 9000, endMs: 12000, midi: 66 },
  { startMs: 12000, endMs: 15000, midi: 64 },
  { startMs: 15000, endMs: 18000, midi: 62 },
  { startMs: 18000, endMs: 21000, midi: 64 },
  { startMs: 21000, endMs: 24000, midi: 66 },
  { startMs: 24000, endMs: 27000, midi: 68 },
  { startMs: 27000, endMs: 30000, midi: 66 },
  { startMs: 30000, endMs: 33000, midi: 64 },
  { startMs: 33000, endMs: 36000, midi: 62 },
]

const DIFFICULTIES = {
  easy: {
    label: 'Easy',
    toleranceCents: 120,
    obstacleSpeed: BASE_OBSTACLE_SPEED - 40,
    gapHeight: BASE_GAP_HEIGHT + 36,
    scoreMultiplier: 1,
  },
  medium: {
    label: 'Medium',
    toleranceCents: 85,
    obstacleSpeed: BASE_OBSTACLE_SPEED,
    gapHeight: BASE_GAP_HEIGHT,
    scoreMultiplier: 1.1,
  },
  hard: {
    label: 'Hard',
    toleranceCents: 55,
    obstacleSpeed: BASE_OBSTACLE_SPEED + 45,
    gapHeight: BASE_GAP_HEIGHT - 26,
    scoreMultiplier: 1.25,
  },
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

function centsOff(targetHz, detectedHz) {
  if (!targetHz || !detectedHz) return 1200
  return 1200 * Math.log2(detectedHz / targetHz)
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function noteFromMidi(midi) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
  const noteName = names[((midi % 12) + 12) % 12]
  const octave = Math.floor(midi / 12) - 1
  return `${noteName}${octave}`
}

function detectPitchYin(samples, sampleRate) {
  const len = samples.length
  const maxTau = Math.floor(sampleRate / 80)
  const minTau = Math.floor(sampleRate / 900)
  if (maxTau >= len || minTau < 2) return null

  const diff = new Float32Array(maxTau + 1)
  for (let tau = 1; tau <= maxTau; tau += 1) {
    let sum = 0
    for (let i = 0; i < len - maxTau; i += 1) {
      const delta = samples[i] - samples[i + tau]
      sum += delta * delta
    }
    diff[tau] = sum
  }

  const cmnd = new Float32Array(maxTau + 1)
  cmnd[0] = 1
  let running = 0
  for (let tau = 1; tau <= maxTau; tau += 1) {
    running += diff[tau]
    cmnd[tau] = (diff[tau] * tau) / (running || 1)
  }

  let tauEstimate = -1
  for (let tau = minTau; tau < maxTau; tau += 1) {
    if (cmnd[tau] < 0.12) {
      while (tau + 1 < maxTau && cmnd[tau + 1] < cmnd[tau]) {
        tau += 1
      }
      tauEstimate = tau
      break
    }
  }

  if (tauEstimate === -1) {
    let bestTau = -1
    let bestVal = 1
    for (let tau = minTau; tau < maxTau; tau += 1) {
      if (cmnd[tau] < bestVal) {
        bestVal = cmnd[tau]
        bestTau = tau
      }
    }
    if (bestTau === -1 || bestVal > 0.4) return null
    tauEstimate = bestTau
  }

  return sampleRate / tauEstimate
}

function analyzeVoice(samples, sampleRate, historyRef) {
  let rms = 0
  for (let i = 0; i < samples.length; i += 1) {
    rms += samples[i] * samples[i]
  }
  rms = Math.sqrt(rms / samples.length)

  // Very low gate so soft singing still gets detected.
  if (rms < 0.0015) {
    historyRef.current = []
    return { hz: null, rms }
  }

  const rawHz = detectPitchYin(samples, sampleRate)
  if (!rawHz || rawHz < 70 || rawHz > 1000) {
    historyRef.current = []
    return { hz: null, rms }
  }

  const nextHistory = [...historyRef.current, rawHz].slice(-PITCH_HISTORY_SIZE)
  historyRef.current = nextHistory
  const sorted = [...nextHistory].sort((a, b) => a - b)
  const middleIndex = Math.floor(sorted.length / 2)
  const smoothedHz =
    sorted.length % 2 === 0
      ? (sorted[middleIndex - 1] + sorted[middleIndex]) / 2
      : sorted[middleIndex]

  return { hz: smoothedHz, rms }
}

function getTargetMidiAt(ms) {
  const slot = toneTrack.find((item) => ms >= item.startMs && ms < item.endMs)
  return slot ? slot.midi : toneTrack[toneTrack.length - 1].midi
}

function makeObstacles() {
  const minMidi = Math.min(...toneTrack.map((item) => item.midi))
  const maxMidi = Math.max(...toneTrack.map((item) => item.midi))
  const span = Math.max(1, maxMidi - minMidi)
  const list = []
  let id = 0
  for (let startMs = 2200; startMs <= SONG_DURATION_MS; startMs += 1400) {
    const midi = getTargetMidiAt(startMs)
    const toneRatio = (midi - minMidi) / span
    list.push({
      id: id += 1,
      startMs,
      midi,
      gapCenterY: 330 - toneRatio * 190,
    })
  }
  return list
}

function App() {
  const [status, setStatus] = useState('idle')
  const [difficultyKey, setDifficultyKey] = useState('medium')
  const [micError, setMicError] = useState('')
  const [audioError, setAudioError] = useState('')
  const [health, setHealth] = useState(MAX_HEALTH)
  const [score, setScore] = useState(0)
  const [gameMs, setGameMs] = useState(0)
  const [playerY, setPlayerY] = useState(GAME_HEIGHT / 2)
  const [livePitch, setLivePitch] = useState(null)
  const [voicePower, setVoicePower] = useState(0)
  const [pitchDeltaCents, setPitchDeltaCents] = useState(null)
  const [latestJudgement, setLatestJudgement] = useState('Waiting...')
  const [clearedObstacleIds, setClearedObstacleIds] = useState([])
  const [matchPercent, setMatchPercent] = useState(0)
  const [scoreDeltaText, setScoreDeltaText] = useState('')
  const [scoreDeltaType, setScoreDeltaType] = useState('neutral')
  const [micSensitivity, setMicSensitivity] = useState(1)

  const audioCtxRef = useRef(null)
  const analyserRef = useRef(null)
  const streamRef = useRef(null)
  const songRef = useRef(null)
  const frameRef = useRef(0)
  const pitchHistoryRef = useRef([])
  const clearedIdsRef = useRef([])
  const stateRef = useRef({
    previousTs: 0,
    velocityY: 0,
    hitCooldownMs: 0,
    playerY: GAME_HEIGHT / 2,
    health: MAX_HEALTH,
    matchScore: 0,
    smoothPower: 0,
    smoothMatch: 0,
    resolvedObstacleIds: {},
  })

  const difficulty = DIFFICULTIES[difficultyKey]
  const obstacles = useMemo(makeObstacles, [])

  useEffect(() => {
    stateRef.current.playerY = playerY
  }, [playerY])

  useEffect(() => {
    stateRef.current.health = health
  }, [health])

  useEffect(() => {
    clearedIdsRef.current = clearedObstacleIds
  }, [clearedObstacleIds])

  useEffect(() => {
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current)
      cleanupAudio()
    }
  }, [])

  function cleanupAudio() {
    if (songRef.current) {
      songRef.current.pause()
      songRef.current.currentTime = 0
      songRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
    analyserRef.current = null
    pitchHistoryRef.current = []
  }

  function endGame(nextStatus) {
    setStatus(nextStatus)
    if (frameRef.current) cancelAnimationFrame(frameRef.current)
    if (songRef.current) songRef.current.pause()
  }

  async function startGame() {
    setMicError('')
    setAudioError('')
    setStatus('starting')
    setHealth(MAX_HEALTH)
    setScore(0)
    setGameMs(0)
    setPlayerY(GAME_HEIGHT / 2)
    setLivePitch(null)
    setVoicePower(0)
    setPitchDeltaCents(null)
    setClearedObstacleIds([])
    setMatchPercent(0)
    setScoreDeltaText('')
    setScoreDeltaType('neutral')
    setLatestJudgement('Use your voice power to fly. Match tone + beat for bonus control.')
    stateRef.current = {
      previousTs: performance.now(),
      velocityY: 0,
      hitCooldownMs: 0,
      playerY: GAME_HEIGHT / 2,
      health: MAX_HEALTH,
      matchScore: 0,
      smoothPower: 0,
      smoothMatch: 0,
      resolvedObstacleIds: {},
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      const context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      const source = context.createMediaStreamSource(stream)
      source.connect(analyser)

      const song = new Audio(SONG_FILE)
      song.preload = 'auto'
      song.crossOrigin = 'anonymous'

      songRef.current = song
      streamRef.current = stream
      audioCtxRef.current = context
      analyserRef.current = analyser

      await song.play()
      setStatus('playing')
      frameRef.current = requestAnimationFrame(gameLoop)
    } catch (error) {
      cleanupAudio()
      setStatus('idle')
      const message = error instanceof Error ? error.message.toLowerCase() : ''
      if (message.includes('user gesture') || message.includes('play')) {
        setAudioError('Audio autoplay blocked. Click Start again.')
      } else {
        setMicError('Microphone access denied or unavailable.')
      }
    }
  }

  function gameLoop(ts) {
    const dt = Math.min((ts - stateRef.current.previousTs) / 1000, 0.033)
    stateRef.current.previousTs = ts
    const songMs = songRef.current ? songRef.current.currentTime * 1000 : 0
    setGameMs(songMs)

    const targetMidi = getTargetMidiAt(songMs)
    const targetHz = midiToFreq(targetMidi)

    const analyser = analyserRef.current
    if (analyser && audioCtxRef.current) {
      const samples = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(samples)
      const { hz, rms } = analyzeVoice(samples, audioCtxRef.current.sampleRate, pitchHistoryRef)
      setLivePitch(hz)

      const adjustedGate = 0.0015 / micSensitivity
      const adjustedRange = 0.032 / micSensitivity
      const normalizedPower = clamp((rms - adjustedGate) / adjustedRange, 0, 1)
      stateRef.current.smoothPower += (normalizedPower - stateRef.current.smoothPower) * 0.2
      const smoothPower = stateRef.current.smoothPower
      setVoicePower(Math.round(smoothPower * 100))

      // Bird always moves when you make voice input.
      if (smoothPower > 0.008) {
        stateRef.current.velocityY -= 950 * micSensitivity * smoothPower * dt
      }

      const beatPhase = (songMs % BEAT_INTERVAL_MS) / BEAT_INTERVAL_MS
      const beatDistance = Math.min(beatPhase, 1 - beatPhase)
      const rhythmCloseness = clamp(1 - beatDistance / 0.28, 0, 1)

      let pitchCloseness = 0
      if (hz) {
        const centsDelta = Math.abs(centsOff(targetHz, hz))
        setPitchDeltaCents(Math.round(centsDelta))
        pitchCloseness = clamp(1 - centsDelta / (difficulty.toleranceCents * 2), 0, 1)
      } else {
        setPitchDeltaCents(null)
      }

      const matchScore = 0.6 * pitchCloseness + 0.4 * rhythmCloseness
      stateRef.current.smoothMatch += (matchScore - stateRef.current.smoothMatch) * 0.18
      const smoothMatch = stateRef.current.smoothMatch
      stateRef.current.matchScore = smoothMatch
      setMatchPercent(Math.round(smoothMatch * 100))

      // Bonus lift when tone+rhythm align with backing track.
      stateRef.current.velocityY -= 1300 * micSensitivity * smoothMatch * smoothPower * dt

      if (smoothMatch > 0.75 && smoothPower > 0.12) {
        setLatestJudgement('Great match! Tone + rhythm synced.')
      } else if (smoothPower > 0.03) {
        setLatestJudgement('Keep singing. Match the target tone and beat for smoother flight.')
      } else {
        setLatestJudgement('Increase voice power to control flight.')
      }
    }

    stateRef.current.velocityY += GRAVITY * dt
    stateRef.current.velocityY *= 0.96
    setPlayerY((prevY) => {
      let nextY = prevY + stateRef.current.velocityY * dt
      if (nextY < PLAYER_RADIUS) {
        nextY = PLAYER_RADIUS
        stateRef.current.velocityY = 0
      }
      if (nextY > GAME_HEIGHT - PLAYER_RADIUS) {
        nextY = GAME_HEIGHT - PLAYER_RADIUS
        stateRef.current.velocityY = 0
      }
      stateRef.current.playerY = nextY
      return nextY
    })

    // Clear gates when match score is strong near gate time.
    for (const obs of obstacles) {
      const timeDelta = Math.abs(songMs - obs.startMs)
      if (timeDelta < 220 && stateRef.current.matchScore > 0.72) {
        setClearedObstacleIds((prev) => (prev.includes(obs.id) ? prev : [...prev, obs.id]))
        const reward = Math.max(1, Math.round(difficulty.scoreMultiplier))
        setScore((prev) => prev + reward)
        setScoreDeltaText(`+${reward}`)
        setScoreDeltaType('positive')
      }
    }

    for (const obs of obstacles) {
      if (stateRef.current.resolvedObstacleIds[obs.id]) continue
      const obstacleX = PLAYER_X + ((obs.startMs - songMs) / 1000) * difficulty.obstacleSpeed
      if (obstacleX + OBSTACLE_WIDTH < PLAYER_X - PLAYER_RADIUS) {
        stateRef.current.resolvedObstacleIds[obs.id] = true
        if (!clearedIdsRef.current.includes(obs.id)) {
          const missPenalty = 1
          setScore((prev) => Math.max(0, prev - missPenalty))
          setScoreDeltaText(`-${missPenalty}`)
          setScoreDeltaType('negative')
          setLatestJudgement('Missed gate: minus points.')
        }
      }
    }

    if (stateRef.current.hitCooldownMs > 0) {
      stateRef.current.hitCooldownMs -= dt * 1000
    } else {
      const colliding = obstacles.some((obs) => {
        const obstacleX = PLAYER_X + ((obs.startMs - songMs) / 1000) * difficulty.obstacleSpeed
        if (obstacleX + OBSTACLE_WIDTH < 0 || obstacleX > GAME_WIDTH) return false
        if (clearedIdsRef.current.includes(obs.id)) return false

        const inX =
          PLAYER_X + PLAYER_RADIUS > obstacleX &&
          PLAYER_X - PLAYER_RADIUS < obstacleX + OBSTACLE_WIDTH
        if (!inX) return false

        const gapTop = obs.gapCenterY - difficulty.gapHeight / 2
        const gapBottom = obs.gapCenterY + difficulty.gapHeight / 2
        return (
          stateRef.current.playerY - PLAYER_RADIUS < gapTop ||
          stateRef.current.playerY + PLAYER_RADIUS > gapBottom
        )
      })

      if (colliding) {
        stateRef.current.hitCooldownMs = 650
        setHealth((prev) => {
          const next = Math.max(prev - 1, 0)
          stateRef.current.health = next
          return next
        })
        const hitPenalty = 2
        setScore((prev) => Math.max(0, prev - hitPenalty))
        setScoreDeltaText(`-${hitPenalty}`)
        setScoreDeltaType('negative')
        setLatestJudgement('Gate hit. Keep voice steady and follow tone + beat.')
      }
    }

    if (songMs >= SONG_DURATION_MS || (songRef.current && songRef.current.ended)) {
      endGame('finished')
      return
    }

    if (stateRef.current.health <= 0) {
      endGame('failed')
      return
    }

    frameRef.current = requestAnimationFrame(gameLoop)
  }

  function resetToMenu() {
    cleanupAudio()
    setStatus('idle')
  }

  const progress = Math.min(Math.round((gameMs / SONG_DURATION_MS) * 100), 100)
  const targetMidi = getTargetMidiAt(gameMs)

  return (
    <main className="app">
      <header className="topbar">
        <div>
          <h1>Singy Bird</h1>
          <p>No lyrics check: control is based on tone + rhythm match with backing audio.</p>
        </div>
        <div className="hud">
          <span>Score: {score}</span>
          <span>Health: {health}/{MAX_HEALTH}</span>
          <span>Progress: {progress}%</span>
        </div>
      </header>

      <section className="difficulty-bar">
        <span>Difficulty:</span>
        {Object.entries(DIFFICULTIES).map(([key, value]) => (
          <button
            key={key}
            type="button"
            className={difficultyKey === key ? 'difficulty active' : 'difficulty'}
            onClick={() => setDifficultyKey(key)}
            disabled={status === 'playing' || status === 'starting'}
          >
            {value.label}
          </button>
        ))}
      </section>

      <section className="difficulty-bar">
        <span>Mic sensitivity:</span>
        <input
          type="range"
          min="0.5"
          max="2"
          step="0.1"
          value={micSensitivity}
          onChange={(event) => setMicSensitivity(Number(event.target.value))}
        />
        <span>{micSensitivity.toFixed(1)}x</span>
      </section>

      <section className="game-shell">
        <div className="game-area" style={{ width: `${GAME_WIDTH}px`, height: `${GAME_HEIGHT}px` }}>
          {obstacles.map((obs) => {
            const obstacleX = PLAYER_X + ((obs.startMs - gameMs) / 1000) * difficulty.obstacleSpeed
            const isCleared = clearedObstacleIds.includes(obs.id)
            return (
              <div key={obs.id}>
                <div
                  className="obstacle"
                  style={{
                    width: `${OBSTACLE_WIDTH}px`,
                    height: `${Math.max(obs.gapCenterY - difficulty.gapHeight / 2, 0)}px`,
                    transform: `translate(${obstacleX}px, 0px)`,
                    opacity: isCleared ? 0.2 : 1,
                  }}
                />
                <div
                  className={isCleared ? 'obstacle-sign plus' : 'obstacle-sign minus'}
                  style={{ transform: `translate(${obstacleX + 16}px, 10px)` }}
                >
                  {isCleared ? '+' : '-'}
                </div>
                <div
                  className="obstacle"
                  style={{
                    width: `${OBSTACLE_WIDTH}px`,
                    height: `${Math.max(GAME_HEIGHT - (obs.gapCenterY + difficulty.gapHeight / 2), 0)}px`,
                    transform: `translate(${obstacleX}px, ${obs.gapCenterY + difficulty.gapHeight / 2}px)`,
                    opacity: isCleared ? 0.2 : 1,
                  }}
                />
              </div>
            )
          })}

          <div
            className="player"
            style={{ transform: `translate(${PLAYER_X - PLAYER_RADIUS}px, ${playerY - PLAYER_RADIUS}px)` }}
          />

          {scoreDeltaText ? (
            <div
              className={scoreDeltaType === 'negative' ? 'score-delta negative' : 'score-delta positive'}
              style={{ transform: `translate(${PLAYER_X + 24}px, ${Math.max(24, playerY - 42)}px)` }}
            >
              {scoreDeltaText}
            </div>
          ) : null}

          {status === 'idle' && (
            <div className="overlay">
              <h2>Ready to sing?</h2>
              <p>Just sing to move the bird. Better tone+beat matching clears gates faster.</p>
              <button onClick={startGame}>Start Game</button>
              {micError && <p className="error">{micError}</p>}
              {audioError && <p className="error">{audioError}</p>}
            </div>
          )}

          {status === 'starting' && (
            <div className="overlay">
              <h2>Loading microphone + song...</h2>
            </div>
          )}

          {(status === 'finished' || status === 'failed') && (
            <div className="overlay">
              <h2>{status === 'finished' ? 'Song Complete!' : 'Game Over'}</h2>
              <p>Final score: {score}</p>
              <p>Gates cleared: {clearedObstacleIds.length}/{obstacles.length}</p>
              <button onClick={resetToMenu}>Play Again</button>
            </div>
          )}
        </div>
      </section>

      <section className="metrics">
        <div className="metric-card">
          <h3>Live pitch (smoothed)</h3>
          <p>{livePitch ? `${Math.round(livePitch)} Hz` : 'No stable voice detected'}</p>
        </div>
        <div className="metric-card">
          <h3>Voice power</h3>
          <p>{voicePower}%</p>
        </div>
        <div className="metric-card">
          <h3>Tone+Rhythm match</h3>
          <p>{matchPercent}%</p>
        </div>
        <div className="metric-card">
          <h3>Judgement</h3>
          <p>{latestJudgement}</p>
        </div>
        <div className="metric-card">
          <h3>Target tone</h3>
          <p>{`${noteFromMidi(targetMidi)} • ${Math.round(midiToFreq(targetMidi))} Hz`}</p>
        </div>
        <div className="metric-card">
          <h3>Pitch error</h3>
          <p>{pitchDeltaCents === null ? '---' : `${pitchDeltaCents} cents`}</p>
        </div>
      </section>

      <footer className="tips">
        <strong>Control tip:</strong> controls are smoothed now. Hold a steady tone for easiest rhythm flight.
      </footer>
    </main>
  )
}

export default App
