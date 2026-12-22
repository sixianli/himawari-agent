#!/usr/bin/env python3
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

BINS = 80
STACK = 7
SPLIT = 40
TOKENS = ["<blank>", "<|zh|>", "▁低", "▁高"]


def model():
    width = BINS * STACK
    low = np.tile(np.arange(BINS) < SPLIT, STACK).astype(np.float32) / (SPLIT * STACK)
    high = np.tile(np.arange(BINS) >= SPLIT, STACK).astype(np.float32) / ((BINS - SPLIT) * STACK)
    weights = np.zeros((width, len(TOKENS)), dtype=np.float32)
    weights[:, 2] = low - high
    weights[:, 3] = high - low
    bias = np.array([1.0, -100.0, 0.0, 0.0], dtype=np.float32)
    integer = lambda name: helper.make_tensor_value_info(name, TensorProto.INT32, [1])
    graph = helper.make_graph(
        [
            helper.make_node("MatMul", ["x", "weights"], ["scored"]),
            helper.make_node("Add", ["scored", "bias"], ["logits"]),
        ],
        "speech-fixture",
        [
            helper.make_tensor_value_info("x", TensorProto.FLOAT, [1, None, width]),
            integer("x_length"),
            integer("language"),
            integer("text_norm"),
        ],
        [helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, None, len(TOKENS)])],
        [numpy_helper.from_array(weights, "weights"), numpy_helper.from_array(bias, "bias")],
    )
    built = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    built.ir_version = 8
    helper.set_model_props(
        built,
        {
            "lfr_window_size": str(STACK),
            "lfr_window_shift": "6",
            "neg_mean": ",".join(["0"] * width),
            "inv_stddev": ",".join(["1"] * width),
            "lang_auto": "0",
            "with_itn": "14",
        },
    )
    onnx.checker.check_model(built)
    return built


def main():
    target = Path(sys.argv[1])
    onnx.save(model(), target / "model.int8.onnx")
    (target / "tokens.txt").write_text("".join(f"{token} {index}\n" for index, token in enumerate(TOKENS)), encoding="utf-8")


main()
