// Persistent libav bridge. Video requests are presentation times in integer
// microseconds, one per line. Replies are fixed-size straight RGBA8 frames.
// Audio writes interleaved s16le PCM. Diagnostics always go to stderr.
#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/imgutils.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>

typedef struct {
    AVFormatContext *media;
    AVCodecContext *codec;
    AVPacket *packet;
    AVStream *stream;
    int eof;
} Reader;

static void check(int ret, const char *action) {
    if (ret >= 0) return;
    char message[AV_ERROR_MAX_STRING_SIZE];
    av_strerror(ret, message, sizeof message);
    fprintf(stderr, "hfz-codec %s: %s\n", action, message);
    exit(1);
}
static void output(const uint8_t *buf, size_t bytes) {
    if (fwrite(buf, 1, bytes, stdout) != bytes) check(AVERROR(EIO), "write");
}
static int number(const char *text, int min, int max) {
    char *end = NULL;
    long x = strtol(text, &end, 10);
    if (*end || x < min || x > max) check(AVERROR(EINVAL), "invalid dimension or rate");
    return (int)x;
}
static void open_reader(Reader *r, const char *path, enum AVMediaType type) {
    AVDictionary *opts = NULL;
    av_dict_set(&opts, "protocol_whitelist", "file", 0);
    check(avformat_open_input(&r->media, path, NULL, &opts), "open");
    av_dict_free(&opts);
    check(avformat_find_stream_info(r->media, NULL), "streams");
    const AVCodec *decoder = NULL;
    int i = av_find_best_stream(r->media, type, -1, -1, &decoder, 0);
    check(i, "find stream");
    r->stream = r->media->streams[i];
    AVCodecParameters *par = r->stream->codecpar;
    if (par->codec_id == AV_CODEC_ID_VP9 && av_dict_get(r->stream->metadata, "alpha_mode", NULL, 0)) {
        const AVCodec *vpx = avcodec_find_decoder_by_name("libvpx-vp9");
        if (vpx) decoder = vpx;
    }
    r->codec = avcodec_alloc_context3(decoder);
    r->packet = av_packet_alloc();
    if (!r->packet || !r->codec) check(AVERROR(ENOMEM), "decoder");
    check(avcodec_parameters_to_context(r->codec, par), "parameters");
    r->codec->thread_count = 2;
    r->codec->pkt_timebase = r->stream->time_base;
    check(avcodec_open2(r->codec, decoder, NULL), "decoder");
}
static int decode(Reader *r, AVFrame *frame) {
    for (;;) {
        int status = avcodec_receive_frame(r->codec, frame);
        if (status == 0) return 1;
        if (status == AVERROR_EOF) return 0;
        if (status != AVERROR(EAGAIN)) check(status, "receive frame");
        if (r->eof) return 0;
        for (;;) {
            status = av_read_frame(r->media, r->packet);
            if (status == AVERROR_EOF) {
                r->eof = 1;
                check(avcodec_send_packet(r->codec, NULL), "flush decoder");
                break;
            }
            check(status, "read packet");
            int use = r->packet->stream_index == r->stream->index;
            if (use) status = avcodec_send_packet(r->codec, r->packet);
            av_packet_unref(r->packet);
            check(status, "send packet");
            if (use) break;
        }
    }
}
static int64_t pts(const AVFrame *f) {
    return f->best_effort_timestamp == AV_NOPTS_VALUE ? f->pts : f->best_effort_timestamp;
}
static void video(Reader *r, int w, int h, const char *fit) {
    AVFrame *current = av_frame_alloc(), *next = av_frame_alloc();
    struct SwsContext *scale = NULL;
    const int64_t origin = r->stream->start_time == AV_NOPTS_VALUE ? 0 : r->stream->start_time;
    const AVRational tb = r->stream->time_base;
    const size_t bytes = (size_t)w*h*4;
    uint8_t *dst = av_mallocz(bytes), *tmp = NULL;
    int oldw = 0, oldh = 0;
    if (!current || !next || !dst) check(AVERROR(ENOMEM),"alloc frame");
    char line[64];
    while (fgets(line, sizeof line, stdin)) {
        char *end;
        int64_t us = strtoll(line, &end, 10);
        if (*end != '\n' || us < 0 || us > 31536000000000LL) check(AVERROR(EINVAL),"seek position");
        int64_t target = origin + av_rescale_q(us, AV_TIME_BASE_Q, tb);
        int64_t behind = target - (current->data[0] ? pts(current) : origin);
        if (behind < 0 || behind > av_rescale_q(2, (AVRational){1,1}, tb)) {
            check(av_seek_frame(r->media, r->stream->index, target, AVSEEK_FLAG_BACKWARD), "seek");
            avcodec_flush_buffers(r->codec);
            av_frame_unref(current);
            av_frame_unref(next);
            r->eof = 0;
        }
        while (next->data[0] || decode(r,next)) {
            if (current->data[0] && pts(next) > target) break;
            av_frame_unref(current);
            av_frame_move_ref(current, next);
            if (pts(current) == AV_NOPTS_VALUE) break;
        }
        if (!current->data[0]) check(AVERROR_EOF,"empty video frame");
        int sw=w, sh=h;
        if (strcmp(fit,"fill")) {
            double sx=(double)w/current->width, sy=(double)h/current->height;
            double factor=!strcmp(fit,"cover")?fmax(sx,sy):fmin(sx,sy);
            sw=(int)fmax(1,round(current->width*factor));
            sh=(int)fmax(1,round(current->height*factor));
        }
        if ((int64_t)sw*sh > 67108864) check(AVERROR(EINVAL),"scale budget");
        if (oldw!=sw || oldh!=sh) {
            oldw=sw; oldh=sh;
            av_freep(&tmp);
            tmp=av_malloc((size_t)sw*sh*4+AV_INPUT_BUFFER_PADDING_SIZE);
            if (!tmp) check(AVERROR(ENOMEM),"scale buffer");
        }
        scale=sws_getCachedContext(scale,current->width,current->height,current->format,
                                  sw,sh,AV_PIX_FMT_RGBA,SWS_BICUBIC,NULL,NULL,NULL);
        if (!scale) check(AVERROR(EINVAL),"scaler");
        uint8_t *planes[4]={tmp,NULL,NULL,NULL};
        int strides[4]={4*sw,0,0,0};
        check(sws_scale(scale,(const uint8_t *const *)current->data,current->linesize,0,current->height,planes,strides),"scale");
        int cw=sw<w?sw:w, ch=sh<h?sh:h;
        if(cw<w||ch<h)memset(dst,0,bytes);
        for (int j=0;j<ch;j++) {
            size_t x=((size_t)(j+(h-ch)/2)*w+(w-cw)/2)*4;
            size_t y=((size_t)(j+(sh-ch)/2)*sw+(sw-cw)/2)*4;
            memcpy(dst+x,tmp+y,(size_t)cw*4);
        }
        output(dst,bytes);
        fflush(stdout);
    }
    av_free(tmp); av_free(dst); sws_freeContext(scale);
    av_frame_free(&current); av_frame_free(&next);
}
static void audio(Reader *r,int rate,int channels) {
    AVFrame *f=av_frame_alloc();
    AVChannelLayout dest;
    av_channel_layout_default(&dest,channels);
    SwrContext *ctx=NULL;
    check(swr_alloc_set_opts2(&ctx,&dest,AV_SAMPLE_FMT_S16,rate,
                 &r->codec->ch_layout,r->codec->sample_fmt,r->codec->sample_rate,0,NULL),"resampler");
    if (r->codec->ch_layout.nb_channels == 1 && channels == 2) {
        const double duplicate[2] = {1.,1.};
        check(swr_set_matrix(ctx,duplicate,1),"mono mapping");
    }
    check(swr_init(ctx),"initialize resampler");
    uint8_t *buf=av_malloc(65536*channels*2);
    if(!buf||!f)check(AVERROR(ENOMEM),"audio buffer");
    for(;;) {
        int active=decode(r,f);
        int n=swr_convert(ctx,&buf,65536,active?(const uint8_t **)f->extended_data:NULL,active?f->nb_samples:0);
        check(n,"convert audio");
        if(!active&&!n)break;
        output(buf,(size_t)n*channels*2);
        av_frame_unref(f);
    }
    av_channel_layout_uninit(&dest);
    swr_free(&ctx); av_free(buf); av_frame_free(&f);
}
int main(int argc,char **argv){
    if (argc == 2 && !strcmp(argv[1],"--version")) {
        printf("hfz-codec/1 avcodec=%u avformat=%u\n",avcodec_version(),avformat_version());
        return 0;
    }
    int v=argc==6&&!strcmp(argv[1],"video");
    if(!v&&!(argc==5&&!strcmp(argv[1],"audio"))){
        fputs("hfz-codec video FILE WIDTH HEIGHT FIT | audio FILE RATE CHANNELS\n",stderr);
        return 2;
    }
    av_log_set_level(AV_LOG_ERROR);
    Reader r={0};
    open_reader(&r,argv[2],v?AVMEDIA_TYPE_VIDEO:AVMEDIA_TYPE_AUDIO);
    if(v)video(&r,number(argv[3],1,8192),number(argv[4],1,8192),argv[5]);
    else audio(&r,number(argv[3],8000,192000),number(argv[4],1,8));
    av_packet_free(&r.packet);
    avcodec_free_context(&r.codec);
    avformat_close_input(&r.media);
    return 0;
}
