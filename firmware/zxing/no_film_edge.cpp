// Camera film codes. zxing-cpp's reader for them does not compile for this board, where uint32_t
// is a different type than on computers, and we never look for them. The linker still wants it.
#include "oned/ODDXFilmEdgeReader.h"

namespace ZXing::OneD {

BarcodeData DXFilmEdgeReader::decodePattern(int, PatternView &, std::unique_ptr<DecodingState> &) const { return {}; }

}  // namespace ZXing::OneD
