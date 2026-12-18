import unittest

from image_dimensions import calculate_target_dimensions


class TargetDimensionTests(unittest.TestCase):
    def test_pre_resize_multipliers_independently_change_aspect_ratio(self):
        self.assertEqual(
            calculate_target_dimensions(512, 512, 0.7, 1, multiply_width=2, multiply_mode="pre resize"),
            (1212, 606),
        )
        self.assertEqual(
            calculate_target_dimensions(512, 512, 0.7, 1, multiply_height=2, multiply_mode="pre resize"),
            (606, 1212),
        )

    def test_post_resize_multiplier_scales_calculated_dimension(self):
        self.assertEqual(
            calculate_target_dimensions(210, 210, 0.1682, 1, multiply_height=2),
            (420, 840),
        )


if __name__ == "__main__":
    unittest.main()
