import json
import subprocess
import unittest
import numpy as np
from export_model import train


class ModelParity(unittest.TestCase):
    def test_worker_matches_sklearn(self):
        rng=np.random.default_rng(404)
        x=rng.normal([125,2,40,53],[100,3,25,30],(150,4)).clip(0)
        js="""import {margin} from './web/engine/forest.mjs'
        import {readFileSync} from 'node:fs'
        console.log(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(margin)))"""
        output=subprocess.check_output(['node','--input-type=module','-e',js],
                                       input=json.dumps(x.tolist()),text=True)
        np.testing.assert_allclose(json.loads(output), train().decision_function(x), atol=1e-6)
