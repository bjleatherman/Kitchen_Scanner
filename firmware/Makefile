# Tests the parts that do not need the board. Only needs a C++ compiler: `make test`
CXXFLAGS += -std=c++17 -Wall -Wextra -Werror -Ilib/core/src
SOURCES = test/test_core.cpp $(wildcard lib/core/src/*.cpp)

.PHONY: test
test: .pio/test_core
	./.pio/test_core ../shared/barcode-vectors.tsv

.pio/test_core: $(SOURCES) $(wildcard lib/core/src/*.h)
	@mkdir -p .pio
	$(CXX) $(CXXFLAGS) $(SOURCES) -o $@
