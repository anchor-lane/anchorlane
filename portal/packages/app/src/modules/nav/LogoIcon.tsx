import { makeStyles } from '@material-ui/core';
import logo from './logo-icon.svg';

const useStyles = makeStyles({
  img: {
    display: 'block',
    width: 'auto',
    height: 28,
  },
});

export const LogoIcon = () => {
  const classes = useStyles();

  // Decorative: the link around it is labelled "Home".
  return <img className={classes.img} src={logo} alt="" />;
};
