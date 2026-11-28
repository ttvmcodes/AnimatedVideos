import argparse
import json
import os
import sys
import tempfile
import numpy as np
import imageio_ffmpeg
import soundfile as sf
from kokoro_onnx import Kokoro

# Ensure ffmpeg from imageio_ffmpeg is on PATH before importing pydub
ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
os.environ["PATH"] = os.path.dirname(ffmpeg_exe) + os.pathsep + os.environ.get("PATH", "")

from pydub import AudioSegment, effects

AudioSegment.converter = ffmpeg_exe


def distribute_words_proportionally(text, start_time, end_time):
    raw_words = text.split()
    if not raw_words:
        return []

    total_chars = sum(max(1, len(w)) for w in raw_words)
    duration = end_time - start_time
    current = start_time
    word_entries = []

    for i, word in enumerate(raw_words):
        weight = max(1, len(word)) / total_chars
        word_dur = duration * weight
        w_start = current
        w_end = end_time if i == len(raw_words) - 1 else current + word_dur
        word_entries.append(
            {
                "word": word,
                "start": round(w_start, 3),
                "end": round(w_end, 3),
            }
        )
        current = w_end

    return word_entries


def generate_ambient_music(duration_sec, sample_rate=24000):
    """Procedurally generate warm, relaxing ambient background music."""
    n_samples = int(duration_sec * sample_rate)
    t = np.linspace(0, duration_sec, n_samples, endpoint=False)

    # Warm Cmaj7 -> Am7 -> Fmaj7 -> G6 chord progression (each chord 4s)
    chords = [
        [261.63, 329.63, 392.00, 493.88],  # Cmaj7
        [220.00, 261.63, 329.63, 392.00],  # Am7
        [174.61, 220.00, 261.63, 329.63],  # Fmaj7
        [196.00, 246.94, 293.66, 329.63],  # G6
    ]

    chord_len = 4.0
    signal = np.zeros(n_samples, dtype=np.float32)

    for idx, freqs in enumerate(chords):
        # Mask for when this chord is active
        cycle_t = np.mod(t, chord_len * len(chords))
        start_c = idx * chord_len
        end_c = (idx + 1) * chord_len
        mask = (cycle_t >= start_c) & (cycle_t < end_c)
        local_t = np.where(mask, cycle_t - start_c, 0.0)

        # Smooth envelope per chord
        env = np.where(
            mask,
            np.sin(np.pi * np.clip(local_t / chord_len, 0.0, 1.0)) ** 0.7,
            0.0,
        )

        chord_wave = np.zeros(n_samples, dtype=np.float32)
        for f in freqs:
            chord_wave += 0.25 * np.sin(2 * np.pi * f * t)
            chord_wave += 0.08 * np.sin(2 * np.pi * (f * 0.5) * t)

        signal += chord_wave * env

    # Soft acoustic pulse every 1.0s
    pulse_t = np.mod(t, 1.0)
    pulse_env = np.exp(-pulse_t * 6.0) * 0.18
    signal += pulse_env * np.sin(2 * np.pi * 130.81 * t)

    # Fade in and fade out
    fade_samples = min(int(1.5 * sample_rate), n_samples // 4)
    if fade_samples > 0:
        signal[:fade_samples] *= np.linspace(0.0, 1.0, fade_samples)
        signal[-fade_samples:] *= np.linspace(1.0, 0.0, fade_samples)

    # Normalize to int16
    max_val = np.max(np.abs(signal)) or 1.0
    pcm = np.int16((signal / max_val) * 32767 * 0.6)
    return AudioSegment(
        pcm.tobytes(),
        frame_rate=sample_rate,
        sample_width=2,
        channels=1,
    )


def compute_lip_sync_envelope(wav_path, fps=30):
    """Compute RMS audio amplitude envelope at 30 FPS (0.0 to 1.0 per frame)."""
    samples, sample_rate = sf.read(wav_path, dtype="float32")
    if samples.ndim > 1:
        samples = np.mean(samples, axis=1)

    total_frames = int(np.ceil((len(samples) / float(sample_rate)) * fps))
    samples_per_frame = sample_rate / float(fps)
    rms_values = []

    for frame in range(total_frames):
        start_idx = int(frame * samples_per_frame)
        end_idx = min(len(samples), int((frame + 1) * samples_per_frame))
        if end_idx <= start_idx:
            rms_values.append(0.0)
        else:
            chunk = samples[start_idx:end_idx]
            rms = float(np.sqrt(np.mean(chunk ** 2)))
            rms_values.append(rms)

    max_rms = max(rms_values) if rms_values else 1.0
    if max_rms < 1e-6:
        max_rms = 1.0

    # Normalize and apply slight curve for natural mouth opening
    normalized = [round(min(1.0, (v / max_rms) ** 0.75), 3) for v in rms_values]
    return normalized


def main():
    parser = argparse.ArgumentParser(description="Generate story audio, subtitles, and lip-sync.")
    parser.add_argument("--story", default="story_01", help="Story folder name (e.g. story_01, story_02)")
    args = parser.parse_args()

    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    story_dir = os.path.join(base_dir, "stories", args.story)
    script_path = os.path.join(story_dir, "script.json")
    output_dir = os.path.join(story_dir, "output")
    os.makedirs(output_dir, exist_ok=True)

    model_path = os.path.join(base_dir, "models", "kokoro-v1.0.onnx")
    voices_path = os.path.join(base_dir, "models", "voices-v1.0.bin")

    if not os.path.exists(script_path):
        print(f"Error: {script_path} not found.", file=sys.stderr)
        sys.exit(1)

    with open(script_path, "r", encoding="utf-8") as f:
        story_data = json.load(f)

    print(f"Loading Kokoro ONNX model for {args.story}...")
    kokoro = Kokoro(model_path, voices_path)

    voiceover_audio = AudioSegment.empty()
    scene_timings = []
    all_words = []
    current_sec = 0.0

    pause_sec = 0.35
    pause_segment = AudioSegment.silent(duration=int(pause_sec * 1000))

    scenes = story_data.get("scenes", [])
    with tempfile.TemporaryDirectory() as tmp_dir:
        for idx, scene in enumerate(scenes):
            scene_id = scene["id"]
            voice = scene.get("voice", "am_adam")
            speed = float(scene.get("speed", 1.0))
            text = scene["text"]

            print(f"Generating audio for {scene_id} (voice={voice}, speed={speed})...")
            samples, sample_rate = kokoro.create(
                text, voice=voice, speed=speed, lang="en-us"
            )

            exact_duration = len(samples) / float(sample_rate)
            start_sec = current_sec
            end_sec = start_sec + exact_duration

            tmp_wav = os.path.join(tmp_dir, f"{scene_id}.wav")
            sf.write(tmp_wav, samples, sample_rate)

            seg = AudioSegment.from_wav(tmp_wav)
            seg = effects.normalize(seg)
            voiceover_audio += seg

            scene_timings.append(
                {
                    "id": scene_id,
                    "visual_preset": scene.get("visual_preset", "station_clock"),
                    "label": scene.get("label", ""),
                    "start": round(start_sec, 3),
                    "end": round(end_sec, 3),
                }
            )

            all_words.extend(distribute_words_proportionally(text, start_sec, end_sec))
            current_sec = end_sec

            if idx < len(scenes) - 1:
                voiceover_audio += pause_segment
                current_sec += pause_sec

    total_duration = round(current_sec, 3)

    # Export clean voiceover first to compute accurate lip-sync envelope
    vo_wav_path = os.path.join(output_dir, "voiceover_only.wav")
    voiceover_audio = effects.normalize(voiceover_audio)
    voiceover_audio.export(vo_wav_path, format="wav")

    print("Computing 30 FPS lip-sync RMS envelope...")
    lip_sync_data = compute_lip_sync_envelope(vo_wav_path, fps=30)
    lip_sync_path = os.path.join(output_dir, "lip_sync.json")
    with open(lip_sync_path, "w", encoding="utf-8") as f:
        json.dump(lip_sync_data, f)
    print(f"Saved lip_sync ({len(lip_sync_data)} frames) to {lip_sync_path}")

    print("Generating ambient background music and mixing at -22dB...")
    ambient = generate_ambient_music(total_duration, sample_rate=24000)
    ambient = ambient - 22.0
    master_audio = voiceover_audio.overlay(ambient)
    master_audio = effects.normalize(master_audio)

    master_wav_path = os.path.join(output_dir, "master_audio.wav")
    master_audio.export(master_wav_path, format="wav")
    print(f"Saved master audio to {master_wav_path} ({total_duration:.2f}s)")

    subtitles_data = {
        "duration": total_duration,
        "scenes": scene_timings,
        "words": all_words,
    }

    subtitles_path = os.path.join(output_dir, "subtitles.json")
    with open(subtitles_path, "w", encoding="utf-8") as f:
        json.dump(subtitles_data, f, indent=2)

    print(f"Saved subtitles ({len(all_words)} words) to {subtitles_path}")


if __name__ == "__main__":
    main()
