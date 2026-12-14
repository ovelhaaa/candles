cmake_minimum_required(VERSION 3.16)
project(candles_signature_cpp VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(CANDLES_ENABLE_SANITIZERS "Enable AddressSanitizer and UndefinedBehaviorSanitizer" OFF)
option(CANDLES_BUILD_TESTS "Build native unit, realtime, and stability tests" ON)
option(CANDLES_BUILD_TOOLS "Build fixture_runner, benchmark, and signature_render tools" ON)

add_library(candles_signature STATIC
    src/SignatureSelective.cpp
)

target_include_directories(candles_signature
    PUBLIC
        ${CMAKE_CURRENT_SOURCE_DIR}/include
        ${CMAKE_CURRENT_SOURCE_DIR}/generated
)

function(candles_apply_flags target_name)
    if(MSVC)
        target_compile_options(${target_name} PRIVATE /W4 /fp:precise)
    else()
        # Strict IEEE-754 determinism: disable fast-math and FMA contraction for ReferencePrecision parity
        target_compile_options(${target_name} PRIVATE
            -Wall -Wextra -Wpedantic
            -fno-fast-math -ffp-contract=off
        )
        if(CANDLES_ENABLE_SANITIZERS)
            target_compile_options(${target_name} PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer -O1 -g)
            target_link_options(${target_name} PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
        endif()
    endif()
endfunction()

candles_apply_flags(candles_signature)

if(CANDLES_BUILD_TESTS)
    enable_testing()

    add_executable(test_primitives tests/unit/test_primitives.cpp)
    target_link_libraries(test_primitives PRIVATE candles_signature)
    candles_apply_flags(test_primitives)
    add_test(NAME unit_primitives COMMAND test_primitives)

    add_executable(test_realtime_alloc tests/realtime/test_realtime_alloc.cpp)
    target_link_libraries(test_realtime_alloc PRIVATE candles_signature)
    candles_apply_flags(test_realtime_alloc)
    add_test(NAME realtime_zero_alloc COMMAND test_realtime_alloc)

    add_executable(test_stability tests/stability/test_stability.cpp)
    target_link_libraries(test_stability PRIVATE candles_signature)
    candles_apply_flags(test_stability)
    add_test(NAME stability_extended COMMAND test_stability)
endif()

if(CANDLES_BUILD_TOOLS)
    add_executable(fixture_runner tools/fixture_runner/main.cpp)
    target_link_libraries(fixture_runner PRIVATE candles_signature)
    candles_apply_flags(fixture_runner)

    add_executable(signature_benchmark tools/benchmark/main.cpp)
    target_link_libraries(signature_benchmark PRIVATE candles_signature)
    candles_apply_flags(signature_benchmark)

    add_executable(signature_render tools/signature_render/main.cpp)
    target_link_libraries(signature_render PRIVATE candles_signature)
    candles_apply_flags(signature_render)

    if(CANDLES_BUILD_TESTS)
        add_test(
            NAME fixture_parity_v1_1
            COMMAND fixture_runner --package ${CMAKE_CURRENT_SOURCE_DIR}/../reference/signature/v1.1
        )
    endif()
endif()
