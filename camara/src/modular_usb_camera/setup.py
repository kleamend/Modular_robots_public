from setuptools import setup

package = "modular_usb_camera"

setup(
    name=package,
    version="0.1.0",
    packages=[package],
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package]),
        ("share/" + package, ["package.xml"]),
    ],
    install_requires=["setuptools"],
    maintainer="Modular Robots",
    maintainer_email="kleamend@users.noreply.github.com",
    description="ROS 2 node for the modular robot USB camera.",
    license="Proprietary",
    entry_points={"console_scripts": ["usb_camera_node = modular_usb_camera.camera_node:main"]},
)
