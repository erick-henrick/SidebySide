#!/bin/sh
set -eu

target=/tmp/cinema-hls
segment_duration=0.625
video_rate="${CINEMA_ENCODER_RATE:-1500k}"
mkdir -p "$target"

exec ffmpeg -hide_banner -nostdin -loglevel warning \
  -thread_queue_size 256 -f x11grab -draw_mouse 0 -video_size 1280x720 -framerate 24 -i "${DISPLAY:-:99.0}" \
  -thread_queue_size 512 -f pulse -i audio_output.monitor \
  -c:v libx264 -preset "${CINEMA_ENCODER_PRESET:-veryfast}" -tune zerolatency -pix_fmt yuv420p -threads 2 \
  -fps_mode vfr -enc_time_base 1:90000 -force_key_frames "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+$segment_duration))" \
  -g 60 -keyint_min 1 -forced-idr 1 -sc_threshold 0 -crf "${CINEMA_ENCODER_CRF:-23}" -maxrate "$video_rate" -bufsize "$video_rate" \
  -c:a aac -b:a 112k -af aresample=async=1 \
  -f hls -hls_start_number_source epoch_us -hls_time "$segment_duration" -hls_list_size 24 \
  -hls_flags delete_segments+independent_segments+program_date_time+temp_file+omit_endlist \
  -hls_segment_filename "$target/chunk-%d.ts" "$target/live.m3u8"
