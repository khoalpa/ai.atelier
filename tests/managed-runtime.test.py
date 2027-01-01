from unittest.mock import patch
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services.ai.features.object_removal.service import retry_strategy
from services.ai.imaging.segmentation import _lower_labels
from services.ai.prompting import catalog

saved = {}
with patch.object(catalog, "read_catalog", return_value=saved), patch("clip.tokenize", side_effect=lambda texts, **kwargs: texts):
    assert _lower_labels() == ["a person wearing trousers", "a person wearing a skirt"]
    saved["lowerDetection"] = {"skirt": "custom skirt"}
    assert _lower_labels() == ["a person wearing trousers", "custom skirt"]
    for status, key in [("residual", "residual"), ("unchanged", "unchanged"),
                        ("preservation-failed", "preservation"), ("unverified", "boundary")]:
        check = {"status": status}
        assert retry_strategy(check)["promptSuffix"] == " " + catalog.RUNTIME_DEFAULTS["removalRetry"][key]
        saved["removalRetry"] = {key: "custom " + key}
        assert retry_strategy(check)["promptSuffix"] == " custom " + key
    saved["removalRetry"] = {"boundary": ""}
    assert retry_strategy({})["promptSuffix"] == ""
