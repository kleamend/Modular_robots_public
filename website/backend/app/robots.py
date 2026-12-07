from .contracts import JointDefinition, RobotDescription


def assembly_signature(robot: RobotDescription) -> tuple:
    """用机械位置和层级比对构型，换节点编号或舵机 ID 后仍可识别同一装配。"""
    children: dict[str | None, list[JointDefinition]] = {}
    for joint in robot.joints:
        children.setdefault(joint.parent_id, []).append(joint)

    def branch(joint: JointDefinition) -> tuple:
        # 按几何特征排序子树，工程输入的关节列表顺序不会影响结果。
        return (joint.role, joint.origin_m, joint.origin_rpy_rad, joint.axis, joint.length_m,
                tuple(sorted(branch(child) for child in children.get(joint.id, []))))

    return robot.profile, len(robot.joints), tuple(sorted(branch(root) for root in children.get(None, [])))


def make_robot(profile: str, version: int = 1) -> RobotDescription:
    # 同一模块使用稳定的关节 ID。父节点排在子节点之前，供三维视图构建层级。
    if profile == "arm":
        roles = ["base_yaw", "shoulder_pitch", "elbow_pitch", "wrist_pitch", "tool_roll"]
        joints = [JointDefinition(
            id=f"J{index + 1:02}", module_id=f"M{index + 1:02}", servo_id=index + 1,
            role=role, parent_id=f"J{index:02}" if index else None,
            origin_m=(0, 0 if index else 0.04, 0),
            axis=(0, 1, 0) if index in (0, 4) else (0, 0, 1),
        ) for index, role in enumerate(roles)]
        return RobotDescription(id="virtual-arm", name="机械臂 A", profile="arm", assembly_version=version, joints=joints)

    if profile == "gimbal":
        # 三轴共点云台占位构型；确认实机构型后由 URDF 关节替换。
        roles = ["pitch", "roll", "yaw"]
        joints = [JointDefinition(
            id=f"J{index + 1:02}", module_id=f"M{index + 1:02}", servo_id=index + 1,
            role=role, parent_id=f"J{index:02}" if index else None,
            origin_m=(0, 0, 0 if index == 0 else 0.05),
            axis=(0, 0, 1), lower_rad=-1.57, upper_rad=1.57,
        ) for index, role in enumerate(roles)]
        return RobotDescription(id="virtual-gimbal", name="三轴云台 A", profile="gimbal",
                                assembly_version=version, joints=joints)

    if profile == "dog":
        # 八自由度机械狗的占位构型；确认实机构型后由 URDF 关节替换。
        roles = ["lf_upper", "lf_lower", "rf_upper", "rf_lower",
                 "lh_upper", "lh_lower", "rh_upper", "rh_lower"]
        joints = [JointDefinition(
            id=f"J{index + 1:02}", module_id=f"M{index + 1:02}", servo_id=index + 1,
            role=role, parent_id=f"J{index:02}" if index else None,
            origin_m=(0, 0, 0 if index == 0 else 0.03),
            axis=(0, 0, 1), lower_rad=-1.57, upper_rad=1.57,
        ) for index, role in enumerate(roles)]
        return RobotDescription(id="virtual-dog", name="机械狗 A", profile="dog",
                                assembly_version=version, joints=joints)

    if profile == "snake":
        # 五自由度机械蛇的占位构型：头→尾 YPYPY，确认实机构型后由 URDF 关节替换。
        roles = ["yaw", "pitch", "yaw", "pitch", "yaw"]
        joints = [JointDefinition(
            id=f"J{index + 1:02}", module_id=f"M{index + 1:02}", servo_id=index + 1,
            role=role, parent_id=f"J{index:02}" if index else None,
            origin_m=(0, 0, 0 if index == 0 else 0.05),
            axis=(0, 0, 1),
            lower_rad=-1.57, upper_rad=1.57,
        ) for index, role in enumerate(roles)]
        return RobotDescription(id="virtual-snake", name="机械蛇 A", profile="snake",
                                assembly_version=version, joints=joints)

    # 髋关节相对机身原点布置。每条腿先添加髋关节，再添加随该髋关节运动的膝关节。
    leg_bases = [
        ("front_left", -0.09, 0.12),
        ("front_right", 0.09, 0.12),
        ("rear_left", -0.09, -0.12),
        ("rear_right", 0.09, -0.12),
    ]
    joints = []
    for leg, (name, x, z) in enumerate(leg_bases):
        for segment in range(2):
            index = leg * 2 + segment + 1
            joints.append(JointDefinition(
                id=f"J{index:02}", module_id=f"M{index:02}", servo_id=index,
                role=f"{name}_{'hip' if segment == 0 else 'knee'}",
                parent_id=f"J{index - 1:02}" if segment else None,
                origin_m=(x, 0.29, z) if segment == 0 else (0, 0, 0),
                origin_rpy_rad=(0, 0, 3.141592653589793) if segment == 0 else (0, 0, 0),
                axis=(1, 0, 0),
            ))
    return RobotDescription(id="virtual-quadruped", name="机械狗 A", profile="quadruped", assembly_version=version, joints=joints)
