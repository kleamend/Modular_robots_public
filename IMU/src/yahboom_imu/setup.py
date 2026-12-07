from setuptools import setup

package_name = 'yahboom_imu'

setup(
    name=package_name,
    version='0.1.0',
    packages=[package_name],
    data_files=[
        ('share/ament_index/resource_index/packages', ['resource/' + package_name]),
        ('share/' + package_name, ['package.xml']),
    ],
    install_requires=['setuptools'],
    zip_safe=True,
    maintainer='Modular Robots',
    maintainer_email='kleamend@users.noreply.github.com',
    description='Yahboom USB IMU driver for ROS 2.',
    license='Proprietary',
    entry_points={
        'console_scripts': ['yahboom_imu_node = yahboom_imu.imu_node:main'],
    },
)
