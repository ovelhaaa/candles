# Candles Signature Selective v1.0.0 — Portable C++17 Native Makefile
# Mirrors CMakeLists.txt exactly for environments without CMake installed.

CXX ?= g++
AR  ?= ar
MODE ?= release

INCLUDES := -Iinclude -Igenerated
BASE_FLAGS := -std=c++17 -Wall -Wextra -Wpedantic -fno-fast-math -ffp-contract=off

ifeq ($(MODE),release)
    BUILD_DIR := build/release
    OPT_FLAGS := -O3 -DNDEBUG
    SAN_FLAGS :=
else ifeq ($(MODE),debug)
    BUILD_DIR := build/debug
    OPT_FLAGS := -O0 -g
    SAN_FLAGS :=
else ifeq ($(MODE),sanitizers)
    BUILD_DIR := build/sanitizers
    OPT_FLAGS := -O1 -g -fno-omit-frame-pointer
    SAN_FLAGS := -fsanitize=address,undefined
else
    $(error Unsupported MODE=$(MODE). Use release, debug, or sanitizers)
endif

CXXFLAGS := $(BASE_FLAGS) $(OPT_FLAGS) $(SAN_FLAGS) $(INCLUDES)
LDFLAGS  := $(SAN_FLAGS)

LIB := $(BUILD_DIR)/libcandles_signature.a
OBJ := $(BUILD_DIR)/SignatureSelective.o

BIN_UNIT      := $(BUILD_DIR)/test_primitives
BIN_REALTIME  := $(BUILD_DIR)/test_realtime_alloc
BIN_STABILITY := $(BUILD_DIR)/test_stability
BIN_FIXTURES  := $(BUILD_DIR)/fixture_runner
BIN_BENCH     := $(BUILD_DIR)/signature_benchmark
BIN_RENDER    := $(BUILD_DIR)/signature_render

ALL_BINS := $(BIN_UNIT) $(BIN_REALTIME) $(BIN_STABILITY) $(BIN_FIXTURES) $(BIN_BENCH) $(BIN_RENDER)

.PHONY: all clean test

all: $(LIB) $(ALL_BINS)

$(BUILD_DIR):
	mkdir -p $(BUILD_DIR)

$(OBJ): src/SignatureSelective.cpp include/candles/signature/SignatureSelective.hpp generated/SignatureSelectiveV1Config.hpp | $(BUILD_DIR)
	$(CXX) $(CXXFLAGS) -c src/SignatureSelective.cpp -o $@

$(LIB): $(OBJ)
	$(AR) rcs $@ $^

$(BIN_UNIT): tests/unit/test_primitives.cpp $(LIB)
	$(CXX) $(CXXFLAGS) tests/unit/test_primitives.cpp $(LIB) $(LDFLAGS) -o $@

$(BIN_REALTIME): tests/realtime/test_realtime_alloc.cpp $(LIB)
	$(CXX) $(CXXFLAGS) tests/realtime/test_realtime_alloc.cpp $(LIB) $(LDFLAGS) -o $@

$(BIN_STABILITY): tests/stability/test_stability.cpp $(LIB)
	$(CXX) $(CXXFLAGS) tests/stability/test_stability.cpp $(LIB) $(LDFLAGS) -o $@

$(BIN_FIXTURES): tools/fixture_runner/main.cpp $(LIB)
	$(CXX) $(CXXFLAGS) tools/fixture_runner/main.cpp $(LIB) $(LDFLAGS) -o $@

$(BIN_BENCH): tools/benchmark/main.cpp $(LIB)
	$(CXX) $(CXXFLAGS) tools/benchmark/main.cpp $(LIB) $(LDFLAGS) -o $@

$(BIN_RENDER): tools/signature_render/main.cpp $(LIB)
	$(CXX) $(CXXFLAGS) tools/signature_render/main.cpp $(LIB) $(LDFLAGS) -o $@

test: all
	$(BIN_UNIT)
	$(BIN_REALTIME)
	$(BIN_STABILITY)
	$(BIN_FIXTURES) --package ../reference/signature/v1.1

clean:
	rm -rf build
