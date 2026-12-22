#ifndef HFZ_H
#define HFZ_H
#include <stdint.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Trusted HFZ1 input and disjoint caller-owned output. Returns RGBA byte
   count, -1 for invalid input, or -2 if the output buffer is too small. */
ptrdiff_t hfz_frame(const uint8_t *src, size_t len, uint32_t frame, uint8_t *dst, size_t capacity);
#ifdef __cplusplus
}
#endif
#endif
