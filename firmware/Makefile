# Tests the parts that do not need the board. `make test` only needs a C++ compiler.
CXXFLAGS += -std=c++17 -Wall -Wextra -Werror -Ilib/core/src
SOURCES = test/test_core.cpp $(wildcard lib/core/src/*.cpp)

.PHONY: test
test: .pio/test_core
	./.pio/test_core ../shared/barcode-vectors.tsv

# Tests reading barcodes from pictures. Needs zxing-cpp, which `pio run -e camera` downloads.
ZXING = .pio/libdeps/camera/zxing-cpp/core/src
ZXING_OBJECTS = $(patsubst %.cpp,.pio/host-zxing/%.o,$(shell cat zxing/sources.txt))
DECODE_FLAGS = -std=c++20 -O2 -DCAMERA_READER -DZXING_INTERNAL -Izxing -isystem $(ZXING) -Ilib/core/src

.PHONY: test-decode
test-decode: $(ZXING_OBJECTS)
	$(CXX) $(DECODE_FLAGS) -Wall -Wextra -Werror test/test_decode.cpp src/decode.cpp src/blurry.cpp src/find_codes.cpp lib/core/src/barcode.cpp lib/core/src/setup_code.cpp \
	  zxing/no_film_edge.cpp $(ZXING_OBJECTS) -o .pio/test_decode
	./.pio/test_decode

.pio/host-zxing/%.o: $(ZXING)/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(DECODE_FLAGS) -w -c $< -o $@

.pio/test_core: $(SOURCES) $(wildcard lib/core/src/*.h)
	@mkdir -p .pio
	$(CXX) $(CXXFLAGS) $(SOURCES) -o $@
