# Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
"""Default context window of dialogue models read from the product config."""

from jiuwenswarm.common.config import get_default_models


def test_unconfigured_dialogue_model_defaults_to_1m_without_mutating_config():
    stored = {
        "model_client_config": {"model_name": "glm-5", "client_provider": "OpenAI"},
        "model_config_obj": {},
        "is_default": True,
    }
    entries = get_default_models({"models": {"defaults": [stored]}})
    assert entries[0]["model_config_obj"]["context_window"] == 1000000
    assert "context_window" not in stored["model_config_obj"]
