add_library(sim_core STATIC simulator.cpp serialize.cpp schematic.cpp verify.cpp)
add_library(sim::core ALIAS sim_core)

target_link_libraries(sim_core
    PUBLIC sim_model
    PRIVATE sim::kernel sim_warnings)

target_compile_features(sim_core PUBLIC cxx_std_23)
