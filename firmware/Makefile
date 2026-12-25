CC ?= cc
HOST_CFLAGS := -std=c11 -Wall -Wextra -Werror -pedantic

.PHONY: check
check: build/pairing_test build/voice_test build/incident_test build/threshold_command_test build/button_filter_test build/sensor_processing_test build/edge_controller_test
	./build/button_filter_test
	./build/sensor_processing_test
	./build/edge_controller_test
	./build/threshold_command_test
	./build/incident_test
	./build/voice_test
	./build/pairing_test

build/button_filter_test: src/button_filter.c src/button_filter.h test/button_filter_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/button_filter.c test/button_filter_test.c -o $@

build/sensor_processing_test: src/sensor_processing.c src/sensor_processing.h test/sensor_processing_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/sensor_processing.c test/sensor_processing_test.c -lm -o $@

build/edge_controller_test: src/edge_controller.c src/edge_controller.h test/edge_controller_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/edge_controller.c test/edge_controller_test.c -o $@

build/threshold_command_test: src/threshold_command.c src/threshold_command.h src/edge_controller.c src/edge_controller.h test/threshold_command_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/threshold_command.c src/edge_controller.c test/threshold_command_test.c -o $@

build/incident_test: src/incident.c src/incident.h src/threshold_command.c src/threshold_command.h src/edge_controller.c src/edge_controller.h test/incident_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/incident.c src/threshold_command.c src/edge_controller.c test/incident_test.c -o $@

build/voice_test: src/voice.c src/voice.h src/incident.c src/incident.h src/edge_controller.c src/threshold_command.c test/voice_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/voice.c src/incident.c src/edge_controller.c src/threshold_command.c test/voice_test.c -o $@

build/pairing_test: src/pairing.c src/pairing.h test/pairing_test.c
	mkdir -p build
	$(CC) $(HOST_CFLAGS) -Isrc src/pairing.c test/pairing_test.c -o $@
